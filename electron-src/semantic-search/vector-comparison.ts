// Higher scores always rank first. Compute the query norm just once, and
// compare squared distances directly when using Euclidean distance.
export function createScorer(query: Float32Array, method: "cosine" | "dot" | "euclidean") {
  if (method === "euclidean") {
    return (candidate: Float32Array) => {
      let sum = 0;
      for (let i = 0; i < query.length; i++) {
        const difference = query[i] - candidate[i];
        sum += difference * difference;
      }
      return -sum;
    };
  }
  const cosine = method === "cosine";
  const queryNorm = cosine ? query.reduce((sum, value) => sum + value * value, 0) : 1;
  return (candidate: Float32Array) => {
    let dot = 0;
    let norm = 0;
    for (let i = 0; i < query.length; i++) {
      const value = candidate[i];
      dot += query[i] * value;
      if (cosine) {
        norm += value * value;
      }
    }
    if (!cosine) {
      return dot;
    }
    const magnitude = Math.sqrt(queryNorm * norm);
    return magnitude === 0 ? 0 : dot / magnitude;
  };
}
