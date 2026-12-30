import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import SqliteDb from "better-sqlite3";
import {
  copyDbAtPath,
  discardStagedDb,
  isUnchangedDbSnapshot,
  stageDbSnapshot,
  verifyDbSnapshot,
} from "../electron-src/data/db-file-utils";
import { BaseDatabase } from "../electron-src/data/base-database";
import { SQLDatabase } from "../electron-src/data/database";
import { MessageTextIndex } from "../electron-src/data/text-index";

const createMessagesFixture = (databasePath: string) => {
  const database = new SqliteDb(databasePath);
  // Keep modern reply, tapback, spam, and filtering metadata absent so the
  // import validator does not accidentally require optional schema extensions.
  database.exec(`
    CREATE TABLE message (guid TEXT, date INTEGER, text TEXT, attributedBody BLOB, is_from_me INTEGER);
    CREATE TABLE chat (guid TEXT, chat_identifier TEXT, display_name TEXT);
    CREATE TABLE handle (id TEXT);
    CREATE TABLE attachment (filename TEXT);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
  `);
  return database;
};

async function verifyLifecycle() {
  const handles: SqliteDb.Database[] = [];
  const setup = Promise.withResolvers<void>();
  const db = new BaseDatabase("Lifecycle", ":memory:", (connection) => {
    handles.push(connection);
    return setup.promise;
  });
  const first = db.initialize();
  assert.equal(first, db.initialize());
  const closing = db.terminate();
  assert.equal(closing, db.terminate());
  const next = db.initialize();
  setup.resolve();
  await assert.rejects(first, /cancelled/);
  await next;
  assert.deepEqual(
    handles.map((handle) => handle.open),
    [false, true],
  );
  await db.terminate();
  assert.equal(handles[1].open, false, "closing before the first Kysely query releases the native handle");
}

async function verifyIndexResume() {
  const db = createMessagesFixture(":memory:");
  try {
    db.exec("INSERT INTO message (guid, text) VALUES ('a','first'),('b','second'),('c','third')");
    const index = new MessageTextIndex(db, 1);
    const building = index.start();
    await index.stop();
    await assert.rejects(building);
    const partial = index.getStatus()!;
    assert.equal(partial.lastRowId, 1);
    assert.equal(partial.complete, false);
    db.exec(`
      ALTER TABLE mimessage_text_projection ADD COLUMN text_hash TEXT NOT NULL DEFAULT '';
      UPDATE mimessage_text_index_state SET schema_version = 2;
    `);
    await index.start();
    const completed = index.getStatus()!;
    assert.equal(completed.sourceFingerprint, partial.sourceFingerprint);
    assert.equal(completed.projectedMessageCount, 3);
    assert.equal(
      db.prepare("SELECT length(text_hash) FROM mimessage_text_projection WHERE message_rowid = 3").pluck().get(),
      64,
    );
    await index.stop();
    db.exec("UPDATE message_fts SET rowid = 4 WHERE rowid = 2");
    await index.start();
    assert.notEqual(
      index.getStatus()!.sourceFingerprint,
      partial.sourceFingerprint,
      "equal counts cannot hide a missing FTS row",
    );
    assert.equal(db.prepare("SELECT text FROM message_fts WHERE rowid = 2").pluck().get(), "second");
    await index.stop();
  } finally {
    db.close();
  }
}

async function verifyBatchedValidation() {
  const db = createMessagesFixture(":memory:");
  const index = new MessageTextIndex(db);
  try {
    await index.start();
    await index.stop();
    db.exec("INSERT INTO message_fts(rowid, text) VALUES (1, 'stale')");
    await index.start();
    assert.equal(db.prepare("SELECT count(*) FROM message_fts").pluck().get(), 0);
    await index.stop();

    // Two full validation batches, gaps in the IDs, and a final batch of
    // messages with no indexable content.
    db.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 16384)
      INSERT INTO message(ROWID, guid, text) SELECT i * 2, 'id-' || i, ' body ' || char(65532) || i || ' ' FROM n;
      INSERT INTO message(guid, text) VALUES (NULL, 'missing'), ('', 'empty'), ('blank', char(65533) || ' ');
    `);
    await index.start();
    const complete = index.getStatus()!;
    assert.equal(complete.projectedMessageCount, 16_384);
    assert.equal(db.prepare("SELECT text FROM message_fts WHERE rowid = 32768").pluck().get(), "body 16384");
    await index.stop();
    const validating = index.start();
    await index.stop();
    await assert.rejects(validating, /cancelled/);
    await index.start();
    assert.deepEqual(index.getStatus(), complete, "a cancelled check must not discard a valid snapshot");
    await index.stop();
    db.exec("UPDATE message_fts SET rowid = 29999 WHERE rowid = 30000");
    await index.start();
    assert.notEqual(index.getStatus()!.sourceFingerprint, complete.sourceFingerprint);
    assert.equal(db.prepare("SELECT text FROM message_fts WHERE rowid = 30000").pluck().get(), "body 15000");
  } finally {
    await index.stop();
    db.close();
  }
}

const run = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mimessage-snapshot-fixture-"));
  const destinationPath = path.join(directory, "existing-messages.db");
  let validSource: SqliteDb.Database | undefined;
  try {
    const destination = createMessagesFixture(destinationPath);
    destination.exec("INSERT INTO message (guid, text) VALUES ('existing', 'preserved original')");
    destination.close();
    const existingBytes = await fs.readFile(destinationPath);

    const unrelatedPath = path.join(directory, "unrelated.db");
    const unrelated = new SqliteDb(unrelatedPath);
    unrelated.exec("CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('not a message database')");
    unrelated.close();
    await assert.rejects(copyDbAtPath(unrelatedPath, destinationPath), /not a compatible Messages database/);
    assert.deepEqual(await fs.readFile(destinationPath), existingBytes, "a rejected import must preserve the copy");

    const incompletePath = path.join(directory, "incomplete.db");
    const incomplete = createMessagesFixture(incompletePath);
    incomplete.exec("ALTER TABLE chat_message_join DROP COLUMN message_id");
    incomplete.close();
    await assert.rejects(stageDbSnapshot(incompletePath, destinationPath), /chat_message_join is missing message_id/);
    assert.deepEqual(await fs.readFile(destinationPath), existingBytes);
    assert.equal(
      (await fs.readdir(directory)).some((filename) => filename.includes(".staged-")),
      false,
      "rejected snapshots must be removed",
    );

    const validPath = path.join(directory, "valid-messages.db");
    validSource = createMessagesFixture(validPath);
    validSource.pragma("journal_mode = WAL");
    validSource.pragma("wal_autocheckpoint = 0");
    validSource.exec(`
      INSERT INTO message (guid, text, is_from_me) VALUES ('wal-message', 'committed in WAL', 1);
      INSERT INTO chat (ROWID, guid, chat_identifier) VALUES (1, 'chat-one', 'fixture');
      INSERT INTO chat_message_join (chat_id, message_id) VALUES (1, 1);
    `);
    assert.ok((await fs.stat(`${validPath}-wal`)).size > 0);
    await copyDbAtPath(validPath, destinationPath);
    verifyDbSnapshot(destinationPath);
    const installed = new SqliteDb(destinationPath);
    let indexStatus;
    try {
      assert.deepEqual(installed.prepare("SELECT guid, text FROM message").all(), [
        { guid: "wal-message", text: "committed in WAL" },
      ]);
      assert.equal(
        installed.prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM chat_message_join").get()?.count,
        1,
      );
      const textIndex = new MessageTextIndex(installed);
      await textIndex.start();
      indexStatus = textIndex.getStatus();
      assert.ok(indexStatus?.complete);
      await textIndex.stop();
    } finally {
      installed.close();
    }
    assert.equal(validSource.prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM message").get()?.count, 1);
    const indexedBytes = await fs.readFile(destinationPath);
    const unchangedStage = await stageDbSnapshot(validPath, destinationPath);
    try {
      assert.equal(await isUnchangedDbSnapshot(unchangedStage, destinationPath), true);
    } finally {
      await discardStagedDb(unchangedStage);
    }
    await copyDbAtPath(validPath, destinationPath, async () =>
      assert.fail("unchanged imports must keep the worker live"),
    );
    assert.deepEqual(
      await fs.readFile(destinationPath),
      indexedBytes,
      "unchanged refresh preserves every installed byte",
    );
    const reopened = new SqliteDb(destinationPath);
    try {
      const reopenedIndex = new MessageTextIndex(reopened);
      await reopenedIndex.start();
      assert.deepEqual(reopenedIndex.getStatus(), indexStatus, "restart preserves the semantic snapshot identity");
      await reopenedIndex.stop();
    } finally {
      reopened.close();
    }

    const legacy = new SQLDatabase("Legacy Messages fixture", destinationPath);
    try {
      await legacy.initialize();
      assert.equal((await legacy.getChatList())[0].text, "committed in WAL");
      assert.equal((await legacy.getMessagesPage(1)).messages[0].guid, "wal-message");
      assert.equal((await legacy.globalSearchTextBased("committed"))[0].guid, "wal-message");
    } finally {
      await legacy.terminate();
    }
    validSource.pragma("wal_checkpoint(TRUNCATE)");
    const checkpointedStage = await stageDbSnapshot(validPath, destinationPath);
    try {
      assert.equal(
        await isUnchangedDbSnapshot(checkpointedStage, destinationPath),
        true,
        "checkpointing unchanged source data must preserve its snapshot identity",
      );
    } finally {
      await discardStagedDb(checkpointedStage);
    }

    // Counts and max ROWID alone cannot detect edits or replacement databases.
    validSource.exec(`
      UPDATE message SET text = 'edited in WAL' WHERE guid = 'wal-message';
      CREATE INDEX mimessage_tapback_target ON message(guid);
      CREATE TABLE mimessage_stale_chat_dates AS SELECT 1 AS chat_id;
    `);
    const changedStage = await stageDbSnapshot(validPath, destinationPath);
    try {
      assert.equal(await isUnchangedDbSnapshot(changedStage, destinationPath), false);
    } finally {
      await discardStagedDb(changedStage);
    }
    const previousBytes = await fs.readFile(destinationPath);
    await assert.rejects(
      copyDbAtPath(validPath, destinationPath, async () => {
        throw new Error("worker busy");
      }),
      /worker busy/,
    );
    assert.deepEqual(
      await fs.readFile(destinationPath),
      previousBytes,
      "failed worker shutdown preserves the installed snapshot",
    );
    validSource.exec(
      "CREATE VIRTUAL TABLE message_fts USING fts5(text, message_id); INSERT INTO message_fts VALUES ('out of date', 'stale')",
    );
    await copyDbAtPath(validPath, destinationPath);
    assert.equal(validSource.prepare("SELECT text FROM message_fts").pluck().get(), "out of date");
    const updated = new SqliteDb(destinationPath, { readonly: true });
    try {
      assert.equal(updated.prepare<[], { text: string }>("SELECT text FROM message").get()?.text, "edited in WAL");
      assert.equal(
        updated
          .prepare(`SELECT 1 FROM sqlite_schema WHERE name IN (
            'mimessage_text_index_state', 'message_fts', 'mimessage_tapback_target', 'mimessage_stale_chat_dates'
          )`)
          .get(),
        undefined,
        "changed source cannot inherit the previous projection or semantic identity",
      );
    } finally {
      updated.close();
    }

    const damagedPath = path.join(directory, "damaged-local-copy.db");
    await fs.writeFile(damagedPath, "damaged local copy");
    await copyDbAtPath(validPath, damagedPath);
    verifyDbSnapshot(damagedPath);
    const repaired = new SqliteDb(damagedPath, { readonly: true });
    try {
      assert.equal(
        repaired.prepare<[], { text: string }>("SELECT text FROM message").get()?.text,
        "edited in WAL",
        "an unreadable installed snapshot cannot prevent a verified replacement from repairing it",
      );
    } finally {
      repaired.close();
    }
    assert.equal(
      (await fs.readdir(directory)).some((filename) => filename.includes(".staged-")),
      false,
    );
    console.log(
      "Database snapshot fixture passed: rejected imports preserve data, WAL import/checkpoint, unchanged index reuse, edits, and damaged-copy recovery",
    );
  } finally {
    validSource?.close();
    await fs.rm(directory, { force: true, recursive: true });
  }
};

await verifyLifecycle();
await verifyIndexResume();
await verifyBatchedValidation();
await run();
