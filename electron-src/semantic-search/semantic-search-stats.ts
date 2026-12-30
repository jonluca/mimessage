import { getSemanticTokenizer } from "./tokenizer";

const EMBEDDING_PRICE_PER_MILLION_TOKENS = 0.1;

export const getStatsForText = async (text: string[]) => {
  let totalTokens = 0;
  const uniqueText = new Set(text);
  uniqueText.delete("");
  if (uniqueText.size) {
    const tokenizer = await getSemanticTokenizer();
    for (const line of uniqueText) {
      totalTokens += tokenizer.estimateTokenCount(line);
    }
  }

  const totalMessages = uniqueText.size;
  // Approximate batched throughput rather than timing individual messages.
  const estimatedTimeMin = Math.max(totalMessages / 35_000, totalTokens / 3_500_000);
  return {
    totalMessages,
    totalTokens,
    averageTokensPerLine: totalMessages ? totalTokens / totalMessages : 0,
    estimatedPrice: (totalTokens / 1_000_000) * EMBEDDING_PRICE_PER_MILLION_TOKENS,
    estimatedTimeMin,
  };
};
