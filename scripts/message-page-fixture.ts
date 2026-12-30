import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serialize } from "node:v8";
import SqliteDb from "better-sqlite3";
import { chatSchema, messageSchema } from "./message-fixture-schema";
import { SQLDatabase } from "../electron-src/data/database";

const run = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mimessage-page-fixture-"));
  const databasePath = path.join(directory, "messages.sqlite");
  const fixture = new SqliteDb(databasePath);
  fixture.exec(`
    ${messageSchema}
    ALTER TABLE message ADD COLUMN is_spam INTEGER DEFAULT 0;
    ALTER TABLE message ADD COLUMN associated_message_guid TEXT;
    ${chatSchema}
    INSERT INTO chat (ROWID, guid, display_name) VALUES
      (1, 'chat-1', 'One'), (2, 'chat-2', 'Two'), (3, 'chat-3', 'Three'), (4, 'chat-4', 'Bulk'),
      (5, 'chat-5', 'Tied dates'), (6, 'chat-6', 'Empty'), (7, 'chat-7', 'Undated'),
      (8, 'chat-8', 'Precise dates'), (9, 'chat-9', 'Date boundary');
    INSERT INTO handle (ROWID, id) VALUES (10, 'first@example.com'), (11, 'second@example.com');
    INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (1, 10), (2, 10), (2, 11);

    INSERT INTO message (ROWID, guid, date, handle_id, text, service) VALUES
      (1, 'guid-1', NULL, 10, 'zero start', 'iMessage'),
      (2, 'guid-2', 100, 10, 'Alpha first', 'iMessage'),
      (3, 'guid-3', 100, 10, 'beta with files', 'iMessage'),
      (4, 'guid-4', 200, 10, 'gamma shared chat', 'iMessage'),
      (5, 'guid-5', 300, 11, 'ALPHA newest', 'iMessage'),
      (6, 'guid-6', 400, 12, 'outside', 'iMessage'),
      (7, 'guid-7', 500, 12, 'earlier tied message', 'iMessage'),
      (8, 'guid-8', 500, 12, 'latest tied message', 'iMessage'),
      (9, 'guid-9', NULL, 12, 'undated message', 'iMessage');
    UPDATE message SET attributedBody = X'1234', payload_data = X'ABCD' WHERE ROWID IN (2, 3, 4);
    UPDATE message SET thread_originator_guid = 'guid-2', thread_originator_part = '0:0:0' WHERE ROWID = 5;
    INSERT INTO chat_message_join (chat_id, message_id, message_date) VALUES
      (1, 1, NULL), (1, 2, 100), (1, 3, 100), (1, 4, 200),
      (2, 4, 200), (2, 5, 300), (3, 6, 400), (5, 7, 500), (5, 8, 500), (7, 9, NULL);
    INSERT INTO attachment (ROWID, mime_type, filename, transfer_name) VALUES
      (21, 'image/png', '/tmp/a.png', 'a.png'),
      (22, 'image/jpeg', '/tmp/b.jpg', 'b.jpg'),
      (23, 'image/png', '/tmp/c.png', 'c.png');
    INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (3, 21), (3, 22), (4, 23);
    INSERT INTO message (
      ROWID, guid, date, handle_id, text, associated_message_type, associated_message_guid
    ) VALUES
      (20, 'reaction-added', 101, 10, 'Liked beta', 2001, 'p:0/guid-3'),
      (21, 'reaction-removed', 102, 10, 'Removed like', 3001, 'p:0/guid-3'),
      (22, 'reaction-retained', 103, 11, 'Loved beta', 2000, 'bp:guid-3');
    INSERT INTO chat_message_join (chat_id, message_id, message_date)
    SELECT 1, ROWID, date FROM message WHERE ROWID BETWEEN 20 AND 22;

    WITH RECURSIVE ids(id) AS (
      SELECT 1000
      UNION ALL
      SELECT id + 1 FROM ids WHERE id < 1204
    )
    INSERT INTO message (ROWID, guid, date, handle_id, text, service)
    SELECT id, 'bulk-' || id, id * 1000, 20, 'bulk fixture', 'iMessage' FROM ids;
    INSERT INTO chat_message_join (chat_id, message_id, message_date)
    SELECT 4, ROWID, date FROM message WHERE ROWID BETWEEN 1000 AND 1204;

    INSERT INTO message (ROWID, guid, date, handle_id, text, service) VALUES
      (1300, 'precision-newer', 800000000000000101, 30, 'Precise newer', 'iMessage'),
      (1301, 'precision-older', 800000000000000100, 30, 'Precise older', 'iMessage'),
      (1302, 'start-boundary', 0, 31, 'midnight boundary', 'iMessage');
    INSERT INTO chat_message_join (chat_id, message_id, message_date)
    SELECT CASE WHEN ROWID = 1302 THEN 9 ELSE 8 END, ROWID, date FROM message WHERE ROWID >= 1300;
    UPDATE chat_message_join SET message_date = 123 WHERE message_id = 1001;
    CREATE INDEX chat_message_date ON chat_message_join (chat_id, message_date DESC, message_id DESC);
  `);
  // Synthetic binary plists exercise the decoded values that the renderer
  // needs after their original attributed-body and rich-link blobs are removed.
  const attachmentBody = Buffer.from(
    "YnBsaXN0MDDRAQJVdmFsdWXRAwRWc3RyaW5nXxAPYmV0YSB3aXRoIGZpbGVzCAsRFBsAAAAAAAABAQAAAAAAAAAFAAAAAAAAAAAAAAAAAAAALQ==",
    "base64",
  );
  const previewBody = Buffer.from(
    "YnBsaXN0MDDRAQJVdmFsdWXRAwRWc3RyaW5nXxATbGF0ZXN0IHRpZWQgbWVzc2FnZQgLERQbAAAAAAAAAQEAAAAAAAAABQAAAAAAAAAAAAAAAAAAADE=",
    "base64",
  );
  const richLinkPayload = Buffer.from(
    "YnBsaXN0MDDTAQIDBAUaWSRhcmNoaXZlclgkb2JqZWN0c1QkdG9wXxAPTlNLZXllZEFyY2hpdmVyowYHClUkbnVsbNEICV8QEHJpY2hMaW5rTWV0YWRhdGGAAtULDA0ODxATFRYZVGljb25VaW1hZ2Vbb3JpZ2luYWxVUkxfEA9zcGVjaWFsaXphdGlvbjJVdGl0bGXRERJfECZyaWNoTGlua0ltYWdlQXR0YWNobWVudFN1YnN0aXR1dGVJbmRleBAA0REUEAFfEBtodHRwczovL2V4YW1wbGUuY29tL2ZpeHR1cmXRFxhYc3VidGl0bGVfEBVGaXh0dXJlIGxpbmsgc3VidGl0bGVfEBJGaXh0dXJlIGxpbmsgdGl0bGXRGxxUcm9vdIABAAgADwAZACIAJwA5AD0AQwBGAFkAWwBmAGsAcQB9AI8AlQCYAMEAwwDGAMgA5gDpAPIBCgEfASIBJwAAAAAAAAIBAAAAAAAAAB0AAAAAAAAAAAAAAAAAAAEp",
    "base64",
  );
  fixture
    .prepare("UPDATE message SET attributedBody = ?, payload_data = ? WHERE ROWID = 2")
    .run(Buffer.alloc(1_048_576), Buffer.alloc(1_048_576));
  fixture.prepare("UPDATE message SET attributedBody = ? WHERE ROWID = 3").run(attachmentBody);
  fixture.prepare("UPDATE message SET text = NULL, attributedBody = ? WHERE ROWID = 8").run(previewBody);
  fixture
    .prepare("UPDATE message SET balloon_bundle_id = ?, payload_data = ? WHERE ROWID = 5")
    .run("com.apple.messages.URLBalloonProvider", richLinkPayload);
  fixture.close();

  const database = new SQLDatabase("Message page fixture", databasePath);
  try {
    await database.initialize();

    const chats = await database.getChatList();
    assert.deepEqual(
      chats.map((chat) => chat.chat_id),
      [8, 4, 5, 3, 2, 1, 9, 7],
      "chat previews must include each nonempty chat once, ordered by its latest message",
    );
    assert.equal(chats.find((chat) => chat.chat_id === 5)?.text, "latest tied message");
    assert.equal(
      chats.some((chat) => "attributedBody" in chat),
      false,
      "chat previews transport decoded text only",
    );
    assert.equal(chats.find((chat) => chat.chat_id === 7)?.text, "undated message");
    assert.deepEqual(
      chats.find((chat) => chat.chat_id === 2)?.handles.map((handle) => handle.id),
      ["first@example.com", "second@example.com"],
    );

    assert.equal((await database.getEarliestMessageDate()).toISOString(), "2001-01-01T00:00:00.000Z");
    assert.deepEqual(await database.globalSearchTextBased(" "), []);
    assert.deepEqual(await database.globalSearchTextBased("A++"), [], "literal punctuation cannot broaden a query");
    assert.deepEqual(await database.globalSearchTextBased("%"), [], "SQL wildcards are literal");
    const filenameHits = await database.globalSearchTextBased("b.jpg", [1]);
    assert.deepEqual(
      filenameHits.map((message) => message.message_id),
      [3],
    );
    assert.equal(filenameHits[0].attachmentMessages?.[0].filename, "/tmp/b.jpg");
    assert.deepEqual(
      await database.globalSearchTextBased("b.jpg", [2]),
      [],
      "attachment search respects the chat scope",
    );

    const latest = await database.getMessagesPage([1, 2], { limit: 2 });
    assert.deepEqual(
      latest.messages.map((message) => message.message_id),
      [4, 5],
    );
    assert.equal(latest.hasOlder, true);
    assert.equal(latest.hasNewer, false);
    assert.equal(latest.olderCursor?.date, "200");
    assert.equal(latest.oldestPredecessor?.message_id, 3);
    assert.equal(latest.newestSuccessor, null);
    assert.equal(latest.messages.filter((message) => message.message_id === 4).length, 1);
    assert.equal(latest.messages[0].attachmentMessages, undefined);
    assert.equal(
      latest.messages[0].text,
      "gamma shared chat",
      "a damaged attachment body must not erase the original text",
    );
    assert.deepEqual(latest.messages[1].reply_origin, {
      attachmentLabel: null,
      guid: "guid-2",
      handle_id: 10,
      is_from_me: false,
      message_id: 2,
      text: "Alpha first",
    });

    const older = await database.getMessagesPage([1, 2], {
      cursor: latest.olderCursor,
      direction: "older",
      limit: 2,
    });
    assert.deepEqual(
      older.messages.map((message) => message.message_id),
      [2, 3],
    );
    assert.equal(older.hasOlder, true);
    assert.equal(older.hasNewer, true);
    assert.equal(older.oldestPredecessor?.message_id, 1);
    assert.equal(older.newestSuccessor?.message_id, 4);
    assert.equal(older.messages[1].attachmentMessages?.length, 1);
    assert.equal("attributedBody" in older.messages[0], false);
    assert.equal("payload_data" in older.messages[0], false);
    assert.equal("attributedBody" in older.messages[1].attachmentMessages![0], false);
    assert.equal("payload_data" in older.messages[1].attachmentMessages![0], false);

    const ranked = await database.fullTextMessageSearchWithGuids(["guid-5", "guid-3", "guid-5", "guid-1"], "");
    assert.deepEqual(
      ranked.map(({ message_id }) => message_id),
      [5, 3, 1],
      "the first occurrence defines result rank",
    );
    assert.equal(ranked[1].attachmentMessages?.[0].attachment_id, 22);
    const globalResults = await database.fullTextMessageSearchWithGuids(["guid-2", "guid-3", "guid-5"], "fixture");
    assert.deepEqual(
      globalResults.map((message) => message.message_id),
      [2, 3, 5],
      "global search preserves ranked results while removing raw binary transport",
    );
    const globalAttachment = globalResults[1].attachmentMessages?.[0];
    assert.ok(globalAttachment);
    for (const message of [...globalResults, globalAttachment]) {
      assert.equal("attributedBody" in message, false);
      assert.equal("payload_data" in message, false);
    }
    assert.ok(serialize(globalResults).byteLength < 10_000, "global search must not transport the 2 MiB raw blobs");
    assert.equal(globalResults[0].text, "Alpha first");
    assert.equal(globalResults[1].text, "beta with files");
    assert.equal(globalAttachment.text, "beta with files");
    assert.equal(globalAttachment.filename, "/tmp/b.jpg");
    assert.deepEqual(globalResults[1].tapbacks, [
      { handle_id: 11, is_from_me: false, reaction_guid: "reaction-retained", type: 2000 },
    ]);
    assert.deepEqual(
      await database.fullTextMessageSearchWithGuids(["reaction-added", "reaction-removed", "reaction-retained"], ""),
      [],
      "tapbacks remain metadata on their target instead of becoming standalone search results",
    );
    assert.deepEqual(globalResults[2].link_metadata, {
      iconAttachmentIndex: 0,
      imageAttachmentIndex: 1,
      originalUrl: "https://example.com/fixture",
      subtitle: "Fixture link subtitle",
      title: "Fixture link title",
    });
    assert.deepEqual(globalResults[2].reply_origin, latest.messages[1].reply_origin);
    assert.ok(globalResults[2].date_obj instanceof Date);

    for (const chatIds of [undefined, [1, 2], [2]]) {
      const sharedResults = await database.fullTextMessageSearchWithGuids(["guid-4"], "gamma", chatIds);
      assert.equal(sharedResults.length, 1);
      assert.deepEqual(
        [sharedResults[0], ...(sharedResults[0].attachmentMessages ?? [])].map((message) => message.attachment_id),
        [23],
        "global search must not duplicate attachments for a message shared between chats",
      );
      assert.equal(sharedResults[0].chat_id, chatIds?.[0] ?? 1);
    }

    const mergedExport = await database.getMessagesForChatId([1, 2]);
    assert.deepEqual(
      mergedExport.map((message) => message.message_id),
      [1, 2, 3, 4, 5],
      "merged exports include each conversation's messages exactly once",
    );
    const sharedExportMessage = mergedExport.find((message) => message.message_id === 4);
    assert.ok(sharedExportMessage);
    assert.deepEqual(
      [sharedExportMessage, ...(sharedExportMessage.attachmentMessages || [])].map((message) => message.attachment_id),
      [23],
      "a message shared between merged chats must not duplicate its attachment",
    );
    assert.deepEqual(
      [mergedExport[2], ...(mergedExport[2].attachmentMessages || [])].map((message) => message.attachment_id),
      [21, 22],
      "merged exports preserve multiple distinct attachments",
    );
    assert.ok(Buffer.isBuffer(mergedExport[1].attributedBody), "exports retain original message blobs");
    assert.equal(mergedExport[1].payload_data?.length, 1_048_576, "raw exports retain non-link payloads");
    const plainExport = await database.getMessagesForChatId([1, 2], false);
    assert.deepEqual(
      plainExport.map((row) => row.text),
      mergedExport.map((row) => row.text),
    );
    assert.deepEqual(plainExport.at(-1)?.link_metadata, mergedExport.at(-1)?.link_metadata);
    assert.ok(plainExport.every((row) => !("attributedBody" in row || "payload_data" in row)));

    const staleDates = await database.getMessagesPage(4, { position: "oldest", limit: 1 });
    assert.equal(staleDates.messages[0].message_id, 1000, "an inconsistent join date cannot reorder the transcript");
    const precisePage = await database.getMessagesPage([8, 9], { limit: 1 });
    assert.equal(precisePage.messages[0].message_id, 1300);
    assert.equal(precisePage.olderCursor?.date, "800000000000000101");
    const previousPage = await database.getMessagesPage([8, 9], { cursor: precisePage.olderCursor, limit: 1 });
    assert.equal(previousPage.messages[0].message_id, 1301, "merged seeks preserve one-nanosecond differences");

    const preciseExport = await database.getMessagesForChatId(8);
    assert.deepEqual(
      preciseExport.map((message) => message.message_id),
      [1301, 1300],
      "exports must order exact SQLite timestamps before nanosecond values lose precision in JavaScript",
    );

    const midnight = new Date("2001-01-01T00:00:00.000Z");
    const boundaryScope = await database.getMessageTextScopeForFilters([9], undefined, midnight, midnight);
    assert.deepEqual(boundaryScope, { messageGuids: ["start-boundary"], texts: ["midnight boundary"] });
    const boundarySearch = await database.fullTextMessageSearchWithGuids(
      ["start-boundary"],
      "boundary",
      [9],
      undefined,
      midnight,
      midnight,
    );
    assert.deepEqual(
      boundarySearch.map((message) => message.message_id),
      [1302],
      "date-filtered search includes messages exactly at its start boundary",
    );

    assert.equal(boundarySearch[0].date_obj?.getTime(), midnight.getTime());
    for (const [anchorMessageId, expected] of [
      [1, [1, 2, 3, 4]],
      [5, [2, 3, 4, 5]],
    ] as const) {
      const centered = await database.getMessagesPage([1, 2], { anchorMessageId, limit: 4 });
      assert.deepEqual(
        centered.messages.map((row) => row.message_id),
        expected,
      );
      assert.equal(centered.hasOlder, anchorMessageId === 5);
      assert.equal(centered.hasNewer, anchorMessageId === 1);
    }
    const attachmentBoundary = await database.getMessagesPage(1, { anchorMessageId: 3, limit: 1 });
    assert.deepEqual(
      attachmentBoundary.messages.map((message) => message.message_id),
      [3],
    );
    assert.equal(attachmentBoundary.messages[0].attachmentMessages?.length, 1);

    const oldest = await database.getMessagesPage([1, 2], { position: "oldest", limit: 2 });
    assert.deepEqual(
      oldest.messages.map((message) => message.message_id),
      [1, 2],
    );
    assert.equal(oldest.hasOlder, false);
    assert.equal(oldest.hasNewer, true);
    assert.equal(oldest.oldestPredecessor, null);
    assert.equal(oldest.newestSuccessor?.message_id, 3);

    const nullDateBoundary = await database.getMessagesPage([1, 2], { position: "oldest", limit: 1 });
    assert.equal(nullDateBoundary.newerCursor?.date, "-9223372036854775808");
    const afterNullDate = await database.getMessagesPage([1, 2], {
      cursor: nullDateBoundary.newerCursor,
      direction: "newer",
      limit: 1,
    });
    assert.deepEqual(
      afterNullDate.messages.map((message) => message.message_id),
      [2],
    );

    const acrossTiedDate = await database.getMessagesPage([1, 2], {
      cursor: afterNullDate.newerCursor,
      direction: "newer",
      limit: 1,
    });
    assert.deepEqual(
      acrossTiedDate.messages.map((message) => message.message_id),
      [3],
    );

    const newer = await database.getMessagesPage([1, 2], {
      cursor: older.newerCursor,
      direction: "newer",
      limit: 2,
    });
    assert.deepEqual(
      newer.messages.map((message) => message.message_id),
      [4, 5],
    );

    const anchored = await database.getMessagesPage([1, 2], { anchorMessageId: 3, limit: 3 });
    assert.deepEqual(
      anchored.messages.map((message) => message.message_id),
      [2, 3, 4],
    );
    assert.equal(anchored.hasOlder, true);
    assert.equal(anchored.hasNewer, true);
    assert.equal(anchored.oldestPredecessor?.message_id, 1);
    assert.equal(anchored.newestSuccessor?.message_id, 5);

    const clamped = await database.getMessagesPage(4, { limit: 10_000 });
    assert.equal(clamped.messages.length, 200);
    for (const limit of [0, 0.1, -1, NaN, Infinity]) {
      await assert.rejects(database.getMessagesPage(1, { limit }), /Invalid result limit/);
    }
    await assert.rejects(
      database.getMessagesPage(1, { cursor: { date: "not-a-date", messageId: 2 } }),
      /Invalid message page cursor/,
    );
    await assert.rejects(database.getMessagesPage(1, { anchorMessageId: -1 }), /Invalid anchor message ID/);

    const literal = await database.searchMessagesForChatId([1, 2], "alpha", false, 10);
    assert.deepEqual(
      literal.map((message) => message.message_id),
      [2, 5],
    );
    assert.equal("attributedBody" in literal[0], false);
    assert.equal("payload_data" in literal[0], false);
    const mergedHits = await database.searchMessagesForChatId([1, 2], "a", false, 3);
    assert.deepEqual(
      mergedHits.map((message) => message.message_id),
      [3, 4, 5],
      "a shared message must not displace another hit before the limit",
    );

    const regex = await database.searchMessagesForChatId(1, "^(alpha|beta)", true, 10);
    assert.deepEqual(
      regex.map((message) => message.message_id),
      [2, 3],
    );
    await assert.rejects(database.searchMessagesForChatId(1, "[", true, 10), /Invalid regular expression/);

    await database.terminate();
    await database.initialize();
    const reopened = await database.getMessagesPage(4, { position: "oldest", limit: 1 });
    assert.equal(reopened.messages[0].message_id, 1000, "persisted join-date exceptions survive a restart");
    assert.deepEqual((await database.getMessagesPage(1)).messages[2].tapbacks, globalResults[1].tapbacks);
  } finally {
    await database.terminate();
    await fs.rm(directory, { recursive: true, force: true });
  }
};

await run();
