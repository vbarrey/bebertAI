import { getPipelineProvider } from "@/lib/pipeline/config";
import type { PipelineParameters } from "@/lib/pipeline/parameters";
import { chunksCollection } from "@/lib/qdrant/collections";
import { buildExcerpts, type Excerpt } from "@/lib/rag/context";
import { embeddingContextLength } from "@/lib/rag/embedding/embedder";
import type { DocumentFilter } from "./document-scope";
import { usesLexicalSearch } from "./hybrid-query";
import { translateQuery, untranslatedQuery } from "./query-translator";
import { DocumentRetriever } from "./retriever";
import { rerankChunks } from "./rerank";

export type PipelineModel = { providerId: string; modelName: string };

/** The translation model of the pipeline, else its generation model (the chat passes the conversation's instead). */
export function defaultTranslationModel({ retrieval, generation }: PipelineParameters): PipelineModel {
  const { translation } = retrieval.hybrid;
  return translation.providerId && translation.modelName ? translation : generation;
}

/**
 * The hybrid search of the chat over the given documents, in the owner's collection: the first pass of every answer
 * and the agent's `rechercher` tool. Excerpts sorted from the most to the least relevant.
 */
export async function searchDocuments({
  query,
  documents,
  userId,
  parameters,
  translationModel = defaultTranslationModel(parameters),
}: {
  query: string;
  // From the conversation scope (documentFilter), among the user's documents.
  documents: DocumentFilter;
  userId: string;
  parameters: PipelineParameters;
  translationModel?: PipelineModel;
}): Promise<Excerpt[]> {
  if ("only" in documents && documents.only.length === 0) return [];

  const { chunking, embedding, retrieval } = parameters;
  const retriever = new DocumentRetriever(
    await getPipelineProvider(embedding, "embedding"),
    embedding.modelName,
    embeddingContextLength(chunking.chunkSize),
  );

  // Same Unicode form as the indexed chunks, normalized after extraction.
  const normalized = query.normalize("NFC");

  // Different models: the translation runs while the query is embedded.
  const [queryEmbedding, translations] = await Promise.all([
    retriever.embedQuery(normalized),
    usesLexicalSearch(retrieval.hybrid)
      ? getPipelineProvider(translationModel, "traduction").then((provider) => translateQuery(provider, translationModel.modelName, normalized))
      : untranslatedQuery(normalized),
  ]);

  const { rerank } = retrieval;
  const reranked = Boolean(rerank.providerId && rerank.modelName);

  const chunks = await retriever.search(queryEmbedding, {
    query: normalized,
    translations,
    // With a reranker: more candidates, of which it keeps topK.
    retrieval: reranked ? { ...retrieval, topK: Math.max(rerank.candidates, retrieval.topK) } : retrieval,
    sparse: embedding.sparse,
    chunkSize: chunking.chunkSize,
    documents,
    collection: chunksCollection(userId),
  });

  const excerpts = buildExcerpts(chunks);
  // Excerpts rather than chunks: the reranker reads each result with its neighbours.
  return reranked ? rerankChunks(normalized, excerpts, rerank, retrieval.topK) : excerpts;
}
