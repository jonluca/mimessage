import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import electron from "electron";
import SqliteDb from "better-sqlite3";
import config from "../package.json" with { type: "json" };
import { chatSchema, messageSchema } from "./message-fixture-schema.ts";

const project = path.resolve(import.meta.dirname, "..");
const success = "Production renderer and database workers passed";

async function runFixture() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mimessage-production-")));
  try {
    const env = { ...process.env, HOME: home, ELECTRON_IS_DEV: "0" };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(electron, [import.meta.filename, home], {
      cwd: project,
      env,
      // Cold Electron and dashboard startup can take over 50s under Rosetta.
      timeout: 90_000,
    });
    assert.ok(stdout.includes(success), stdout);
    console.log(success);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function launch() {
  // The actual production bundle binds its IPC channels and custom protocol
  // before app readiness. Isolate both its worker paths and Electron's stores.
  const { app, dialog, ipcMain } = electron;
  const home = process.argv.at(-1);
  assert.equal(os.homedir(), home);
  assert.ok(path.basename(home).startsWith("mimessage-production-"));
  const directory = path.join(home, "Library", "Application Support", config.build.appId);
  fs.mkdirSync(directory, { recursive: true });
  app.setPath("userData", directory);
  app.setPath("sessionData", directory);
  app.setAppPath(project);
  app.disableHardwareAcceleration();
  const db = new SqliteDb(path.join(directory, "db.sqlite"));
  try {
    db.exec(`
      ${chatSchema}
      ${messageSchema}
      INSERT INTO chat(ROWID, guid, display_name) VALUES (1, 'chat', 'Synthetic conversation');
      INSERT INTO message(ROWID, guid, date, text) VALUES (1, 'example', 700000000000000000, 'Synthetic needle');
      INSERT INTO chat_message_join SELECT 1, ROWID, date FROM message;
    `);
  } finally {
    db.close();
  }

  const fail = (error) => {
    console.error(error);
    app.exit(1);
  };
  dialog.showErrorBox = (title, body) => fail(new Error(`${title} ${body}`));
  app.once("browser-window-created", (_, window) => {
    // Never query system permissions or read the machine's contacts.
    const stubs = {
      checkPermissions: () => ({ contactsSkipped: true, contactsStatus: "denied", diskAccessStatus: "authorized" }),
      contacts: () => [],
      requestPerms: () => assert.fail("Unexpected permission request"),
      copyLocalDb: () => assert.fail("Unexpected database import"),
    };
    for (const [channel, respond] of Object.entries(stubs)) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, respond);
    }
    window.show = window.focus = () => {};
    window.webContents.setBackgroundThrottling(false);
    window.webContents.on("console-message", (details) => {
      if (details.level === "error") {
        fail(new Error(details.message));
      }
    });
    window.webContents.once("did-finish-load", () => {
      checkWindow(window.webContents).then(() => {
        console.log(success);
        app.quit();
      }, fail);
    });
  });
  createRequire(import.meta.url)(path.join(project, config.main));
}

async function checkWindow(contents) {
  // Exercise the exported HTML under the real CSP, including hydration,
  // preload, IPC, a page fetch and lazy semantic setup without an API call.
  const inWindow = (code) =>
    contents.executeJavaScript(`(async () => {
    async function waitFor(selector) {
      const deadline = performance.now() + 30_000;
      while (!document.querySelector(selector)) {
        if (performance.now() > deadline) throw new Error("Missing " + selector);
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return document.querySelector(selector);
    }
    ${code}
  })()`);
  await inWindow(`
    (await waitFor(".conversation-row")).click();
    await waitFor('[data-message-id="1"]');
    (await waitFor(".conversation-search-input")).focus();
  `);
  await contents.insertText("needle");
  const match = await inWindow(
    `return (await waitFor(".sidebar-search-message-preview .sidebar-search-match")).textContent`,
  );
  assert.equal(match, "needle");
  const stats = await inWindow(`return window.ipcRenderer.invoke("calculateSemanticSearchStatsEnhanced")`);
  assert.equal(stats.totalMessages, 1);
  assert.equal(stats.completedAlready, 0);

  // Open the dynamically loaded dashboard through the same event as the menu.
  contents.send("openWrapped");
  const dashboard = await inWindow(`
    await waitFor(".wrapped-chart-grid canvas");
    return Array.from(document.querySelectorAll(".wrapped-stat-value"), node => node.textContent);
  `);
  assert.deepEqual(dashboard.slice(0, 2), ["0", "1"]);
}

if (process.versions.electron) {
  launch();
} else {
  await runFixture();
}
