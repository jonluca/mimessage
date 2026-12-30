import type { GPT4Tokenizer } from "gpt4-tokenizer";
import type { PendingEmbedding } from "./batch-utils";

export const MAX_INPUT_TOKENS = 7000;

interface EmbeddingInput extends PendingEmbedding {
  chunkIndex: number;
  messageGuid: string;
  messageText: string;
}

export const getEmbeddingInputs = (
  records: { messageGuid: string; text: string }[],
  tokenizer: Pick<GPT4Tokenizer, "encode" | "chunkText">,
  maxInputTokens = MAX_INPUT_TOKENS,
): EmbeddingInput[] => {
  if (!Number.isSafeInteger(maxInputTokens) || maxInputTokens <= 0) {
    throw new RangeError("maxInputTokens must be a positive safe integer");
  }
  const chunksByText = new Map<string, PendingEmbedding[]>();
  return records.flatMap((record) => {
    let chunks = chunksByText.get(record.text);
    if (!chunks) {
      const tokenCount = tokenizer.encode(record.text).length;
      if (tokenCount <= maxInputTokens) {
        chunks = [{ input: record.text, tokenCount }];
      } else {
        // A token can contain only part of a Unicode character's UTF-8 bytes.
        // The tokenizer backs chunk boundaries up to preserve complete characters.
        let textOffset = 0;
        chunks = tokenizer.chunkText(record.text, maxInputTokens).map((chunk) => {
          // Its UTF-8 decoder consumes a leading BOM in each chunk. Preserve
          // that character when it was part of the original message text.
          const input = record.text[textOffset] === "\uFEFF" ? "\uFEFF" + chunk.text : chunk.text;
          textOffset += input.length;
          return { input, tokenCount: chunk.bpe.length };
        });
      }
      // Repeated messages still need separate provenance, but only prepare
      // their chunks once per page. Release the cache when the page is complete.
      chunksByText.set(record.text, chunks);
    }
    return chunks.map((chunk, chunkIndex) => ({
      ...chunk,
      chunkIndex,
      messageGuid: record.messageGuid,
      messageText: record.text,
    }));
  });
};
