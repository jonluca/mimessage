import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import type { semanticQuery } from "../electron-src/semantic-search/semantic-search";

const run = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mimessage-semantic-query-fixture-"));
  const fixturePath = path.join(directory, "fixture.cjs");
  try {
    await build({
      stdin: {
        contents: `
          export { semanticQuery } from "./electron-src/semantic-search/semantic-search";
          export { calls, saved } from "./electron-src/workers/database-worker";
          export { saveEmbeddingBatches } from "./electron-src/semantic-search/batch-utils";
          export { requests } from "openai";
        `,
        resolveDir: process.cwd(),
        loader: "ts",
      },
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: fixturePath,
      plugins: [
        {
          name: "isolated-semantic-query",
          setup(builder) {
            builder.onResolve({ filter: /^openai$/ }, () => ({ path: "openai", namespace: "fixture" }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
              contents: `
                export const requests = [];
                export default class OpenAI {
                  embeddings = { create: async (request) => {
                    requests.push(request);
                    return { data: [{ index: 0, embedding: [1, 0] }] };
                  }};
                }
              `,
            }));
            builder.onLoad({ filter: /electron-src\/workers\/database-worker\.ts$/ }, () => ({
              contents: `
                export const calls = [];
                export const saved = [];
                const cache = new Map();
                export default { getEmbeddingsWorker: async () => ({
                  insertEmbeddings: async (entries) => saved.push(entries),
                  getQueryEmbedding: async (query) => {
                    calls.push("getQueryEmbedding");
                    return cache.has(query) ? { embedding: cache.get(query) } : null;
                  },
                  getEmbeddingByText: async () => { calls.push("getEmbeddingByText"); return null; },
                  putQueryEmbedding: async (query, model, values) => {
                    calls.push("putQueryEmbedding");
                    cache.set(query, new Float32Array(values));
                  },
                  calculateSimilarity: async (embedding, method, options) => {
                    calls.push("calculateSimilarity");
                    return options.allowedTexts ?? ["unfiltered match"];
                  },
                })};
              `,
            }));
            builder.onLoad({ filter: /electron-src\/ipc\/ipc\.ts$/ }, () => ({
              contents: "export const handleIpc = () => {};",
            }));
            builder.onLoad({ filter: /electron-src\/utils\/logger\.ts$/ }, () => ({
              contents: "export default { info: () => {}, error: () => {} };",
            }));
          },
        },
      ],
      logLevel: "silent",
    });
    const fixture = createRequire(path.join(process.cwd(), "package.json"))(fixturePath) as {
      calls: string[];
      requests: { input: string; model: string }[];
      semanticQuery: typeof semanticQuery;
      saved: { input: string; values: number[] }[][];
      saveEmbeddingBatches: (client: unknown, chunks: { input: string; tokenCount: number }[]) => Promise<void>;
    };
    const query = { openAiKey: "fixture-only", queryText: "fixture query", snapshotId: "fixture-snapshot" };

    assert.deepEqual(await fixture.semanticQuery({ ...query, allowedTexts: [] }), []);
    assert.deepEqual(fixture.requests, [], "empty filters must not send or pay for an embedding request");
    assert.deepEqual(fixture.calls, [], "empty filters must not depend on query-cache availability");

    assert.deepEqual(await fixture.semanticQuery({ ...query, allowedTexts: ["filtered match"] }), ["filtered match"]);
    assert.equal(fixture.requests.length, 1, "nonempty filters still create missing query embeddings");
    assert.deepEqual(await fixture.semanticQuery(query), ["unfiltered match"]);
    assert.equal(fixture.requests.length, 1, "the query embedding cache remains reusable across filter changes");

    fixture.calls.length = 0;
    assert.deepEqual(await fixture.semanticQuery({ ...query, allowedTexts: [] }), []);
    assert.deepEqual(fixture.calls, [], "empty filters short circuit even after a query was cached");
    const chunks = Array.from({ length: 2049 }, (_, index) => ({ input: String(index), tokenCount: 1 }));
    const client = {
      embeddings: {
        create: async ({ input }: { input: string[] }) => ({
          data: input.map((text, index) => ({ index, embedding: [Number(text)] })).reverse(),
        }),
      },
    };
    await fixture.saveEmbeddingBatches(client, chunks);
    assert.deepEqual(
      fixture.saved.map((batch) => batch.length),
      [2048, 1],
    );
    assert.deepEqual(fixture.saved[0][0], { input: "0", values: [0] }, "responses follow the input index");
    fixture.saved.length = 0;
    await fixture.saveEmbeddingBatches(
      client,
      chunks.slice(0, 41).map((chunk) => ({ ...chunk, tokenCount: 7000 })),
    );
    assert.deepEqual(
      fixture.saved.map((batch) => batch.length),
      [40, 1],
    );
    for (const data of [
      [],
      [
        { index: 0, embedding: [1] },
        { index: 0, embedding: [2] },
      ],
    ]) {
      const badClient = { embeddings: { create: async () => ({ data }) } };
      await assert.rejects(fixture.saveEmbeddingBatches(badClient, chunks.slice(0, 2)), /OpenAI returned/);
    }
    assert.equal(fixture.saved.length, 2, "malformed batches must not be stored");
    console.log("Semantic query and batch fixtures passed");
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
};

await run();
