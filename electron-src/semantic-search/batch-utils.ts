import { setTimeout as delay } from "node:timers/promises";
import type OpenAI from "openai";
import { pRateLimit } from "p-ratelimit";
import logger from "../utils/logger";
import dbWorker from "../workers/database-worker";

export interface PendingEmbedding {
  input: string;
  tokenCount: number;
}

export const OPENAI_EMBEDDING_MODEL = "text-embedding-ada-002";
const MAX_BATCH_INPUTS = 2_048;
// Leave headroom for differences between the local and server tokenizers.
const MAX_BATCH_TOKENS = 280_000;
const MAX_RATE_LIMIT_RETRIES = 6;
const rateLimit = pRateLimit({ interval: 60_000, rate: 3_500, concurrency: 60 });

async function requestBatch(openai: OpenAI, input: string[]) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rateLimit(() => openai.embeddings.create({ input, model: OPENAI_EMBEDDING_MODEL }));
    } catch (error) {
      if (
        !error ||
        typeof error !== "object" ||
        !("status" in error) ||
        error.status !== 429 ||
        attempt >= MAX_RATE_LIMIT_RETRIES
      ) {
        throw error;
      }
      const timeout = Math.min(10_000 * 2 ** attempt, 60_000);
      logger.warn(`OpenAI rate limit exceeded, retrying in ${timeout}ms`);
      await delay(timeout);
    }
  }
}

// A page is processed serially. Persist each batch before paying for the next
// so a retry can reuse every vector already on disk.
export async function saveEmbeddingBatches(openai: OpenAI, chunks: PendingEmbedding[]) {
  let start = 0;
  while (start < chunks.length) {
    const input: string[] = [];
    let tokens = 0;
    while (start < chunks.length && input.length < MAX_BATCH_INPUTS) {
      const chunk = chunks[start];
      if (tokens + chunk.tokenCount > MAX_BATCH_TOKENS) {
        break;
      }
      input.push(chunk.input);
      tokens += chunk.tokenCount;
      start++;
    }
    if (!input.length) {
      throw new RangeError("Embedding input exceeds the batch token limit");
    }
    const { data } = await requestBatch(openai, input);
    if (data.length !== input.length) {
      throw new Error(`OpenAI returned ${data.length} embeddings for ${input.length} inputs`);
    }
    const ordered = data.toSorted((a, b) => a.index - b.index);
    const vectors = ordered.map(({ index, embedding }, position) => {
      if (index !== position || !embedding?.length || !embedding.every(Number.isFinite)) {
        throw new Error("OpenAI returned an invalid embedding or input index");
      }
      return { input: input[index], values: embedding };
    });
    const store = await dbWorker.getEmbeddingsWorker();
    await store.insertEmbeddings(vectors, OPENAI_EMBEDDING_MODEL);
  }
}
