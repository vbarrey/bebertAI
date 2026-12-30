import { prisma } from "@/lib/prisma";
import type { IndexedChunk } from "@/lib/rag/types";
import { Chunk, type Prisma } from "@prisma/client";
import { deleteDocumentEmbeddings } from "@/lib/qdrant/points";

/**
 * Replaces the chunks of a document with new ones.
 * @param documentId the id of the document to update
 * @param chunks the new chunks to replace the old ones with
 * @returns the updated chunks
 * @throws an error if the document is not found or if there is an error updating the chunks
 */
export async function replaceDocumentChunks(
  documentId: string,
  chunks: IndexedChunk[],
) {
  return prisma.$transaction(async (tx) => {
    await tx.chunk.deleteMany({
      where: {
        documentId,
      },
    });

    let createdChunks: Chunk[] = [];

    if (chunks.length > 0) {
      createdChunks = await tx.chunk.createManyAndReturn({
        data: chunks.map((chunk) => ({
          documentId,
          position: chunk.position,
          text: chunk.text,
          language: chunk.language,
          pageNumber: chunk.pageNumber,
          x: chunk.bounds?.x,
          y: chunk.bounds?.y,
          width: chunk.bounds?.width,
          height: chunk.bounds?.height,
        })),
      });
    }

    return createdChunks;
  });
}
/**
 * An image found without content: its chunks and vectors go, it stays indexed without them (never searched nor
 * cited). `where` narrows which document may be marked, false when it was not: claimed meanwhile by an indexing.
 */
export async function markDocumentEmpty(
  document: { id: string; userId: string },
  data: { chunkedWith?: string } = {},
  where: Prisma.DocumentWhereInput = {},
): Promise<boolean> {
  const marked = await prisma.$transaction(async (tx) => {
    const { count } = await tx.document.updateMany({ where: { AND: [where, { id: document.id }] }, data: { ...data, emptyContent: true } });
    if (count) await tx.chunk.deleteMany({ where: { documentId: document.id } });
    return count > 0;
  });
  if (marked) await deleteDocumentEmbeddings(document.userId, document.id);
  return marked;
}
