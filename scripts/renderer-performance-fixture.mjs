import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import electron from "electron";
import { build } from "esbuild";

const projectRoot = path.resolve(import.meta.dirname, "..");

async function bundleFixture(directory, baseline) {
  await build({
    entryPoints: [path.join(import.meta.dirname, "renderer-fixture.jsx")],
    bundle: true,
    jsx: "automatic",
    platform: "browser",
    loader: { ".ttf": "file", ".png": "file" },
    plugins: [
      {
        name: "fixture-ai",
        setup(builder) {
          builder.onLoad({ filter: /src\/utils\/openai\.ts$/ }, () => ({
            contents: `export default {
            generatePrompts: () => [],
            runCompletion: () => new Promise((resolve, reject) => {
              globalThis.fixtureAiResolve = resolve;
              globalThis.fixtureAiReject = reject;
            }),
          };`,
          }));
        },
      },
    ],
    outfile: path.join(directory, "fixture.js"),
    define: {
      global: "globalThis",
      "globalThis.fixtureBaseline": String(baseline),
      "process.env.NODE_ENV": '"development"',
    },
    banner: { js: "globalThis.ipcRenderer = { invoke: async () => null };" },
  });
  await fs.cp(path.join(projectRoot, "src/public/sf-symbols"), path.join(directory, "sf-symbols"), { recursive: true });
  await fs.writeFile(
    path.join(directory, "index.html"),
    '<!doctype html><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>',
  );
}

async function runWindow(directory) {
  const { app, BrowserWindow } = electron;
  app.setPath("userData", directory);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const window = new BrowserWindow({
    show: false,
    width: 1000,
    height: 800,
    webPreferences: { backgroundThrottling: false },
  });
  await window.loadFile(path.join(directory, "index.html"));
  const result = await window.webContents.executeJavaScript("window.fixtureResult");
  const screenshot = process.env.MIMESSAGE_RENDERER_SCREENSHOT;
  if (screenshot) {
    await fs.writeFile(screenshot, (await window.webContents.capturePage()).toPNG());
  }
  await window.webContents.executeJavaScript("window.fixtureCleanup()");
  console.log("RENDERER_RESULT " + JSON.stringify(result));
}

async function runFixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mimessage-renderer-fixture-"));
  const baseline = process.argv.includes("--baseline");
  try {
    await bundleFixture(directory, baseline);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(electron, [import.meta.filename, directory], {
      cwd: projectRoot,
      env,
      timeout: 30_000,
    });
    const line = stdout.split("\n").find((value) => value.startsWith("RENDERER_RESULT "));
    assert.ok(line, stdout);
    const result = JSON.parse(line.slice("RENDERER_RESULT ".length));
    if (!baseline) {
      assert.deepEqual(result.selection, { chatRows: 2, messageRows: 0 });
      assert.deepEqual(result.aliasSelection, { chatRows: 0, messageRows: 0 });
      assert.deepEqual(result.parentUpdate, { chatRows: 0, messageRows: 0 });
      assert.deepEqual(result.boundaryUpdate, { chatRows: 0, messageRows: 1 });
    }
    console.log(JSON.stringify({ baseline, rowsMounted: 20, ...result }, null, 2));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

if (process.versions.electron) {
  // Electron emits ready once this entry module has finished evaluating.
  runWindow(process.argv.at(-1)).then(
    () => electron.app.exit(0),
    (error) => {
      console.error(error);
      electron.app.exit(1);
    },
  );
} else {
  await runFixture();
}
