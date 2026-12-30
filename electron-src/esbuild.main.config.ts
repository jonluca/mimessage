import type { BuildOptions } from "esbuild";

export const electronOutputDirectory = "build/electron-src";

export const electronConfig = (dev: boolean): BuildOptions => ({
  platform: "node",
  entryPoints: [
    "electron-src/index.ts",
    "electron-src/workers/worker.ts",
    "electron-src/workers/embeddings-worker.ts",
    "electron-src/utils/preload.ts",
  ],
  bundle: true,
  outbase: "electron-src",
  outdir: electronOutputDirectory,
  // CommonJS bundling would inline the tokenizer vocabulary into both
  // launch bundles even though it is imported dynamically.
  external: ["electron", "next", "better-sqlite3", "electron-mac-contacts", "gpt4-tokenizer"],
  minify: !dev,
  define: { "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
  sourcemap: dev ? "inline" : "external",
  target: "node24",
});
