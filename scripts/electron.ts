import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { build, context } from "esbuild";
import { electronConfig, electronOutputDirectory } from "../electron-src/esbuild.main.config";
import { buildLiquidGlassAddon } from "./build-liquid-glass.mjs";

async function develop(args: string[]) {
  const binary: string = createRequire(import.meta.url)("electron");
  const entry = path.resolve(electronOutputDirectory, "index.js");
  let electron: ChildProcess | undefined;
  let closing = false;

  async function stopElectron() {
    const child = electron;
    electron = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    const exited = once(child, "close");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 2000);
    child.kill("SIGTERM");
    await exited.finally(() => clearTimeout(timeout));
  }

  const watcher = await context({
    ...electronConfig(true),
    plugins: [
      {
        name: "restart-electron",
        setup(build) {
          // esbuild waits for onEnd, serializing restarts across rapid edits.
          build.onEnd(async ({ errors }) => {
            if (errors.length || closing) {
              return;
            }
            await stopElectron();
            if (closing) {
              return;
            }
            const child = spawn(binary, [entry, ...args], {
              env: { ...process.env, NODE_ENV: "development" },
              stdio: "inherit",
            });
            electron = child;
            child.on("error", (error) => console.error("Could not run Electron", error));
            child.once("close", (code) => {
              if (electron === child) {
                void shutdown(code ?? 1);
              }
            });
          });
        },
      },
    ],
  });

  async function shutdown(code = 0) {
    if (closing) {
      return;
    }
    closing = true;
    process.exitCode = code;
    await Promise.all([stopElectron(), watcher.dispose()]);
  }
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  await watcher.watch();
}

const [command, ...args] = process.argv.slice(2);
if (command !== "build" && command !== "dev") {
  throw new Error("Usage: tsx scripts/electron.ts <build|dev> [electron arguments]");
}
await buildLiquidGlassAddon();
await rm(electronOutputDirectory, { force: true, recursive: true });
if (command === "build") {
  await build(electronConfig(false));
} else {
  await develop(args[0] === "--" ? args.slice(1) : args);
}
