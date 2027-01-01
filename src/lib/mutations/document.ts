import { prisma } from "@/lib/prisma";
import {
  DocumentSourceType,
  IndexingStatus,
  Prisma,
} from "@prisma/client";

import { DocumentFormat } from "@/lib/documents/format";
import { deleteDocumentFile } from "@/lib/documents/storage";
import { deleteDocumentEmbeddings } from "@/lib/qdrant/points";

export async function createDocument(data: {
  id?: string;
  userId: string;
  storagePath?: string | null;
  displayName: string;
  format: DocumentFormat;
  fileSize: number;
  checksum: string;
  language?: string;
  sourceType: DocumentSourceType;
  sourceRef?: string | null;
  driveAccountEmail?: string | null;
  sourcePath?: string | null;
  indexingStatus: IndexingStatus;
  // Imported for this project only.
  ownerProjectId?: string | null;
  // The synced Drive folder it comes from, and Drive's modifiedTime of the file read.
  sourceId?: string | null;
  sourceModifiedTime?: string | null;
}, db: Prisma.TransactionClient = prisma) {
  return db.document.create({
    data,
  });
}

// Null when the text is too short or too mixed to tell.
export async function setDocumentLanguage(documentId: string, language: string | null) {
  return prisma.document.update({
    where: { id: documentId },
    data: { language },
  });
}

// The user's vectors were deleted (null: every user's): their documents no longer answer the chat until they are
// reindexed.
export function flagIndexedDocumentsForReindex(
  userId: string | null,
  db: Prisma.TransactionClient = prisma,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return db.document.updateMany({
    where: { userId: userId ?? undefined, indexingStatus: IndexingStatus.PROCESSED },
    data: { indexingStatus: IndexingStatus.NEEDREINDEX },
  });
}

/**
 * Adds documents already in the app to the selection of a project; its own documents are left as they are.
 * The user's project and documents only: anything else is ignored.
 */
export async function addToProjectSelection(userId: string, projectId: string, documentIds: string[]) {
    if (!(await prisma.project.count({ where: { id: projectId, userId } }))) return;

    const documents = await prisma.document.findMany({
        where: { userId, id: { in: documentIds }, OR: [{ ownerProjectId: null }, { ownerProjectId: { not: projectId } }] },
        select: { id: true },
    });

    for (const { id } of documents) {
        await prisma.projectDocument.upsert({
            where: { projectId_documentId: { projectId, documentId: id } },
            create: { projectId, documentId: id },
            update: {},
        });
    }
}

/** Deletes the user's document, its stored file and its vectors; false when the user has no such document. */
export async function deleteUserDocument(userId: string, documentId: string): Promise<boolean> {
  const document = await prisma.document.findUnique({
    where: { id: documentId, userId },
    select: { id: true, storagePath: true },
  });

  if (!document) return false;

  await prisma.document.delete({ where: { id: document.id } });
  await deleteDocumentFile(document.storagePath);

  await deleteDocumentEmbeddings(userId, document.id).catch((error) =>
    console.error(`Failed to delete embeddings of document ${document.id}:`, error),
  );

  return true;
}
