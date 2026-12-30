import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import SqliteDb from "better-sqlite3";
import { SQLDatabase } from "../electron-src/data/database";
import { chatSchema, messageSchema } from "./message-fixture-schema";

// A large conversation mixed with short ones exercises a different query
// plan than an even distribution across hundreds of small chats.
const messageCount = 200_000;
const longChat = messageCount / 2;
const repetitions = 5;
const directory = await mkdtemp(path.join(os.tmpdir(), "mimessage-large-library-"));
const databasePath = path.join(directory, "messages.sqlite");
const database = new SQLDatabase("Large library fixture", databasePath);
const timings: Record<string, number> = {};

async function measure<T>(name: string, operation: () => Promise<T>, runs = repetitions) {
  const samples = [];
  let result: T;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    result = await operation();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  timings[name] = Number(samples[Math.floor(runs / 2)].toFixed(2));
  return result!;
}

try {
  const fixture = new SqliteDb(databasePath);
  try {
    fixture.exec(`
      ${chatSchema}
      ${messageSchema}
      ALTER TABLE message ADD COLUMN associated_message_guid TEXT;
      ALTER TABLE message ADD COLUMN is_spam INTEGER DEFAULT 0;
      WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM ids WHERE id < 1000)
      INSERT INTO chat(ROWID, guid) SELECT id, 'chat-' || id FROM ids;
      WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM ids WHERE id < ${messageCount})
      INSERT INTO message(ROWID, guid, date, is_from_me, handle_id, text, associated_message_type,
                          associated_message_guid, attributedBody, payload_data)
      SELECT id, 'message-' || id, 700000000000000000 + id * 600000000000, id % 2, id % 9 + 1,
        CASE WHEN id % 20 = 0 THEN 'Liked a message'
             WHEN id % 997 = 0 THEN 'special needle-' || id
             ELSE 'Meet at the station at ' || (id % 24) || ' today ' || id END,
        CASE WHEN id % 20 = 0 THEN 2001 ELSE 0 END,
        CASE WHEN id % 20 = 0 THEN 'p:0/message-' || (id - 1) END,
        zeroblob(256), zeroblob(128)
      FROM ids;
      INSERT INTO chat_message_join
        SELECT CASE WHEN ROWID <= ${longChat} THEN 1 ELSE 2 + (ROWID % 999) END, ROWID, date FROM message;
      INSERT INTO attachment(ROWID, filename, mime_type)
        SELECT ROWID, '/tmp/photo-' || ROWID || '.jpg', 'image/jpeg' FROM message WHERE ROWID % 31 = 0;
      INSERT INTO message_attachment_join SELECT ROWID, ROWID FROM attachment;
      CREATE INDEX chat_message_date ON chat_message_join(chat_id, message_date DESC, message_id DESC);
      CREATE INDEX join_message_id ON chat_message_join(message_id);
      CREATE UNIQUE INDEX message_guid ON message(guid);
      CREATE INDEX message_date ON message(date);
      CREATE INDEX reaction_guid ON message(associated_message_guid);
      CREATE INDEX attachment_join ON message_attachment_join(attachment_id);
      ANALYZE;
    `);
  } finally {
    fixture.close();
  }

  await measure(
    "initialIndex",
    async () => {
      await database.initialize();
      await database.waitForTextIndex();
    },
    1,
  );
  const fingerprint = await database.getTextIndexSnapshotId();
  await database.terminate();
  await measure(
    "reopen",
    async () => {
      await database.initialize();
      await database.getChatList();
    },
    1,
  );
  const first = await measure("openChat", () => database.getMessagesPage(1), 1);
  assert.equal(first.messages.length, 100);
  assert.equal(first.messages.at(-1)?.message_id, longChat - 1);
  assert.equal(first.messages.at(-1)?.tapbacks?.[0].reaction_guid, `message-${longChat}`);
  assert.equal(await database.getTextIndexSnapshotId(), fingerprint);
  let cursor = first.olderCursor;
  await measure("scrollPage", async () => {
    const page = await database.getMessagesPage(1, { cursor, direction: "older" });
    assert.equal(page.messages.length, 100);
    assert.ok(page.messages.at(-1)!.message_id < cursor!.messageId);
    assert.equal(page.newestSuccessor?.message_id, cursor!.messageId);
    cursor = page.olderCursor;
  });
  const anchorMessageId = longChat / 2 - 1;
  const anchored = await measure("jumpToMessage", () => database.getMessagesPage(1, { anchorMessageId }));
  assert.equal(anchored.messages[49].message_id, anchorMessageId);
  const thread = await measure("searchInChat", () => database.searchMessagesForChatId(1, "needle", false, 1000));
  const global = await measure("searchAll", () => database.globalSearchTextBased("needle"));
  const expected = Array.from({ length: Math.floor(messageCount / 997) }, (_, i) => (i + 1) * 997).filter(
    (id) => id % 20 !== 0,
  );
  assert.deepEqual(
    thread.map((message) => message.message_id),
    expected.filter((id) => id <= longChat),
  );
  assert.deepEqual(
    global.map((message) => message.message_id).sort((a, b) => a - b),
    expected,
  );
  const common = await measure("commonWord", () => database.globalSearchTextBased("station"));
  assert.equal(common.length, 1000);
  const recent = await measure("commonInChat", () => database.searchMessagesForChatId(1, "station", false, 1000));
  const latestMatches = [];
  for (let id = longChat; latestMatches.length < 1000; id--) {
    if (id % 20 && id % 997) {
      latestMatches.push(id);
    }
  }
  latestMatches.reverse();
  assert.deepEqual(
    recent.map((row) => row.message_id),
    latestMatches,
  );
  const regex = await measure("regexInChat", () => database.searchMessagesForChatId(1, "^Meet at", true, 1000), 3);
  assert.deepEqual(
    regex.map((row) => row.message_id),
    latestMatches,
  );
  const stats = await measure("wrapped", () => database.calculateWrappedStats(0));
  assert.equal(stats.messageCount.received + stats.messageCount.sent, messageCount);
  assert.equal(
    stats.chartStats.byHour.reduce((sum, count) => sum + count, 0),
    messageCount,
  );
  console.log(JSON.stringify({ messageCount, longChat, repetitions, milliseconds: timings }));
} finally {
  await database.terminate();
  await rm(directory, { recursive: true, force: true });
}
