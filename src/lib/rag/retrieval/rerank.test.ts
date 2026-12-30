import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AIProviderClient } from "@/lib/ai/provider";
import type { RerankRequest } from "@/lib/ai/tools";
import { rerankChunks } from "./rerank";

const chunks = [{ text: "a" }, { text: "b" }, { text: "c" }];
const rerank = { providerId: "p", modelName: "rerank-2.5", candidates: 20 };

const reranker = (rerankFn: (input: RerankRequest) => Promise<{ index: number; score: number }[]>) =>
  async () => ({ name: "Voyage", rerank: rerankFn }) as unknown as AIProviderClient;

describe("rerankChunks", () => {
  it("keeps the first topK without a reranker", async () => {
    const unused = async () => assert.fail("no provider without a reranker");
    assert.deepEqual(await rerankChunks("q", chunks, { ...rerank, providerId: "" }, 2, unused), chunks.slice(0, 2));
  });

  it("keeps the topK the reranker finds best, in its order", async () => {
    const requests: RerankRequest[] = [];
    const getProvider = reranker(async (input) => {
      requests.push(input);
      return [{ index: 2, score: 0.9 }, { index: 0, score: 0.5 }, { index: 1, score: 0.1 }];
    });

    assert.deepEqual(await rerankChunks("q", chunks, rerank, 2, getProvider), [{ text: "c" }, { text: "a" }]);
    assert.deepEqual(requests, [{ model: "rerank-2.5", query: "q", documents: ["a", "b", "c"], topN: 2 }]);
  });

  it("keeps the original order when the reranker fails", async () => {
    const getProvider = reranker(async () => { throw new Error("429"); });
    const error = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await rerankChunks("q", chunks, rerank, 2, getProvider), chunks.slice(0, 2));
    } finally {
      console.error = error;
    }
  });
});
