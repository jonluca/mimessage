import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getConversationExportIds, getConversationForExport } from "../src/utils/conversation-export";
import type { Chat } from "../src/interfaces";
import { fileURLToPath } from "node:url";
import { attachmentUrl } from "../src/utils/attachments";
import { createAssetHandler, createRendererHandler, rendererOrigin } from "../electron-src/utils/routes";
import { transcript } from "../electron-src/utils/transcript";
import { copyExportAttachment, writeStagedExport } from "../electron-src/utils/staged-export";

async function verifyFileRoutes(directory: string) {
  const name = "image #1 & 2%+.txt";
  const filename = path.join(directory, name);
  await fs.writeFile(filename, "file contents");
  const read = async (url: string, init: RequestInit) => {
    const data = await fs.readFile(fileURLToPath(url));
    return new Response(data, {
      headers: { "Content-Length": String(data.length) },
      status: new Headers(init.headers).has("Range") ? 206 : 200,
    });
  };
  const assets = createAssetHandler(directory, read);
  const renderer = createRendererHandler(directory, read);
  const assetUrl = attachmentUrl({ filename });
  const siteUrl = rendererOrigin + "/" + encodeURIComponent(name);
  for (const [handler, url] of [
    [assets, assetUrl],
    [renderer, siteUrl],
  ] as const) {
    assert.equal(await (await handler(new Request(url))).text(), "file contents");
    const head = await handler(new Request(url, { method: "HEAD" }));
    assert.equal(head.body, null);
    assert.equal(head.headers.get("content-length"), "13");
    assert.equal((await handler(new Request(url, { method: "PUT" }))).status, 405);
  }
  const media = await assets(new Request(assetUrl, { headers: { origin: rendererOrigin, Range: "bytes=0-12" } }));
  assert.equal(media.status, 206);
  assert.equal(media.headers.get("access-control-allow-origin"), rendererOrigin);
  const other = await assets(new Request(assetUrl, { headers: { origin: "https://example.test" } }));
  assert.equal(other.headers.get("access-control-allow-origin"), null);
  const link = path.join(directory, "retained-link");
  assert.equal((await assets(new Request(attachmentUrl({ filename: link })))).status, 403);
  assert.equal((await renderer(new Request(rendererOrigin + "/retained-link"))).status, 403);
  assert.equal((await renderer(new Request(rendererOrigin + "/invalid%XX"))).status, 400);
  assert.equal((await renderer(new Request(rendererOrigin + "/missing"))).status, 404);
}

const run = async () => {
  const phoneHandle = { ROWID: 10, id: "+15550000001", contact: { parsedName: "Fixture Person" } };
  const emailHandle = { ROWID: 11, id: "fixture@example.com", contact: { parsedName: "Fixture Person" } };
  const chat = { chat_id: 1, sameParticipantChatIds: [1, 2, 2], handles: [phoneHandle] };
  const otherChat = { chat_id: 2, sameParticipantChatIds: [1, 2], handles: [emailHandle, phoneHandle] };
  const exportedChat = getConversationForExport(
    chat,
    new Map([
      [1, chat],
      [2, otherChat],
    ]),
  );
  assert.deepEqual(getConversationExportIds(exportedChat), [1, 2], "export must query every merged conversation once");
  assert.deepEqual(exportedChat.handles, [phoneHandle, emailHandle], "alternate addresses retain their contact names");
  assert.deepEqual(getConversationExportIds({ chat_id: 3 }), [3], "unmerged conversations still export normally");
  assert.throws(() => getConversationExportIds({ chat_id: 1, sameParticipantChatIds: [2, NaN] }), /Invalid/);

  const time = new Date("2024-01-03T19:23:15Z");
  const rows = [
    { handle_id: 10, is_from_me: 0, text: '=Hi, "there"\nagain', date_obj: time, payload_data: new Uint8Array([0, 1]) },
    { handle_id: null, is_from_me: 1, text: null },
  ];
  const render = (format: "csv" | "txt" | "json", full = false) =>
    [...transcript(rows, [phoneHandle] as Chat["handles"], format, full)].join("");
  assert.equal(
    render("csv"),
    `text,date,date_read,date_delivered,from
"'=Hi, ""there""
again",2024-01-03T19:23:15.000Z,,,'+15550000001 (Fixture Person)
,,,,Me`,
  );
  assert.equal(JSON.parse(render("json"))[0].date, time.toISOString());
  assert.deepEqual(JSON.parse(render("json", true))[0].payload_data, { type: "Buffer", data: [0, 1] });
  assert.equal(render("txt").includes("undefined"), false);
  assert.deepEqual(JSON.parse([...transcript([], [], "json", true)].join("")), []);

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mimessage-export-fixture-"));
  const filePath = path.join(directory, "conversation.json");
  const attachmentsPath = path.join(directory, "conversation-attachments");
  const attachmentName = "1-10-file.txt";
  const sourcePath = path.join(directory, "source.txt");
  const outsidePath = path.join(directory, "outside.txt");
  const exportVersion = async (version: string) =>
    writeStagedExport(filePath, true, async (staged) => {
      await fs.writeFile(staged.filePath, JSON.stringify({ version }));
      await fs.writeFile(sourcePath, version);
      await copyExportAttachment(sourcePath, path.join(staged.attachmentsPath!, attachmentName));
    });
  const assertVersion = async (version: string) => {
    assert.deepEqual(JSON.parse(await fs.readFile(filePath, "utf8")), { version });
    assert.equal(await fs.readFile(path.join(attachmentsPath, attachmentName), "utf8"), version);
  };

  try {
    await assert.rejects(
      writeStagedExport(directory, false, async () => {}),
      /destination must be a file/,
    );
    await exportVersion("first");
    await assertVersion("first");
    await fs.writeFile(path.join(attachmentsPath, "retained.txt"), "older attachment still kept");
    await fs.writeFile(outsidePath, "outside must remain unchanged");
    await fs.symlink(outsidePath, path.join(attachmentsPath, "retained-link"));
    await verifyFileRoutes(attachmentsPath);
    await fs.rm(path.join(attachmentsPath, attachmentName));
    await fs.symlink(outsidePath, path.join(attachmentsPath, attachmentName));
    await exportVersion("second");
    await assertVersion("second");
    assert.equal(await fs.readFile(path.join(attachmentsPath, "retained.txt"), "utf8"), "older attachment still kept");
    assert.equal(await fs.readlink(path.join(attachmentsPath, "retained-link")), outsidePath);
    assert.equal(await fs.readFile(outsidePath, "utf8"), "outside must remain unchanged");
    assert.equal((await fs.lstat(path.join(attachmentsPath, attachmentName))).isSymbolicLink(), false);

    await assert.rejects(
      writeStagedExport(filePath, true, async (staged) => {
        await fs.writeFile(staged.filePath, "incomplete replacement");
        await fs.copyFile(path.join(directory, "missing-source"), path.join(staged.attachmentsPath!, attachmentName));
      }),
      { code: "ENOENT" },
    );
    await assertVersion("second");

    // Lose a staged directory just before installation: the transcript has
    // already been replaced when the second rename fails, so both originals
    // must be restored rather than leaving a mixed export.
    await assert.rejects(
      writeStagedExport(filePath, true, async (staged) => {
        await fs.writeFile(staged.filePath, "replacement that must roll back");
        await fs.rm(staged.attachmentsPath!, { recursive: true });
      }),
      { code: "ENOENT" },
    );
    await assertVersion("second");

    await writeStagedExport(filePath, false, async (staged) => {
      assert.equal(staged.attachmentsPath, undefined);
      await fs.writeFile(staged.filePath, JSON.stringify({ version: "transcript only" }));
    });
    assert.equal(await fs.readFile(path.join(attachmentsPath, attachmentName), "utf8"), "second");
    assert.equal(
      (await fs.readdir(directory)).some((name) => name.startsWith(".mimessage-export-")),
      false,
    );
    console.log(
      "Conversation export fixture passed: merged identities, repeated export, retained files, safe symlinks, failure preservation, rollback",
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
};

await run();
