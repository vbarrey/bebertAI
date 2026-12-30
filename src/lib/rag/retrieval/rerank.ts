import { supportsReranking } from "@/lib/ai/tools";
import { getPipelineProvider } from "@/lib/pipeline/config";
import type { PipelineParameters } from "@/lib/pipeline/parameters";

/**
 * The topK chunks the reranker finds the most relevant to the query, best first. Without a reranker configured, the
 * first topK in their order. The reranker never fails the chat: on error, logged, the original order is kept.
 */
export async function rerankChunks<T extends { text: string }>(
  query: string,
  chunks: T[],
  rerank: PipelineParameters["retrieval"]["rerank"],
  topK: number,
  getProvider = getPipelineProvider,
): Promise<T[]> {
  if (!rerank.providerId || !rerank.modelName || chunks.length === 0) return chunks.slice(0, topK);

  try {
    const client = await getProvider(rerank, "reranking");
    if (!supportsReranking(client)) throw new Error(`Le fournisseur « ${client.name} » ne propose pas de reranking.`);

    const ranked = await client.rerank({
      model: rerank.modelName,
      query,
      documents: chunks.map((chunk) => chunk.text),
      topN: topK,
    });
    return ranked.slice(0, topK).flatMap(({ index }) => chunks[index] ?? []);
  } catch (error) {
    console.error("Reranking failed, original order kept:", error);
    return chunks.slice(0, topK);
  }
}
