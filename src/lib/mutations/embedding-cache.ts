import { prisma } from "@/lib/prisma";

/**
 * Stores embeddings as float32, the precision Qdrant stores them in.
 * Two documents embedded at once may share a chunk text: ON CONFLICT DO NOTHING keeps the first, atomically (an
 * upsert reads then inserts, and the second insert of the same key failed the job).
 */
export async function cacheEmbeddings(entries: Map<string, number[]>): Promise<void> {
    await prisma.embeddingCache.createMany({
        data: [...entries].map(([key, embedding]) => ({ key, embedding: new Uint8Array(new Float32Array(embedding).buffer) })),
        skipDuplicates: true,
    });
}
