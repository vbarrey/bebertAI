"use server";

// The admins' indexing actions: they act on the documents of every user. Each export starts with requireAdmin.

import { revalidatePath } from "next/cache";
import { IndexingStatus, JobStatus, type Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import type { PipelineConfig } from "@/lib/pipeline/config";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { FAILED_DOCUMENTS_WHERE, STALE_DOCUMENTS_WHERE } from "@/lib/queries/admin-indexing";
import { enqueueIndexingJob } from "@/lib/queue/indexing";
import { requireAdmin } from "@/lib/session";

type AdminIndexingResult = { queued: number; error?: string };

/** Indexes the given documents again, whoever owns them; not those being indexed. */
export async function retryDocumentsIndexing(documentIds: string[]): Promise<AdminIndexingResult> {
  await requireAdmin();

  // Any value can be sent to a server action.
  if (!Array.isArray(documentIds) || !documentIds.every((id) => typeof id === "string")) {
    return { queued: 0, error: "Liste de documents invalide." };
  }

  return reindexEach(documentIds);
}

/** Indexes again every document whose vectors were deleted by a pipeline change. */
export async function reindexStaleDocuments(): Promise<AdminIndexingResult> {
  await requireAdmin();
  return reindexEach(await documentIds(STALE_DOCUMENTS_WHERE));
}

/** Indexes again every document whose last indexing failed or was cancelled. */
export async function retryFailedDocuments(): Promise<AdminIndexingResult> {
  await requireAdmin();
  return reindexEach(await documentIds(FAILED_DOCUMENTS_WHERE));
}

async function documentIds(where: Prisma.DocumentWhereInput) {
  const documents = await prisma.document.findMany({ where, select: { id: true } });
  return documents.map(({ id }) => id);
}

/** One after the other (SQLite transactions), the pipeline read once for the whole call. */
async function reindexEach(documentIds: string[]): Promise<AdminIndexingResult> {
  let config: PipelineConfig | undefined;
  let queued = 0;
  let error: string | undefined;

  for (const documentId of documentIds) {
    const result = await reindexDocument(documentId, async () => (config ??= await instancePipelineConfig(documentId)));

    if ("error" in result) error ??= result.error;
    else queued++;
  }

  revalidatePath("/admin/indexation");
  revalidatePath("/documents");

  return error ? { queued, error } : { queued };
}

// The only call to change once the instance config is merged: getPipelineConfig() takes no argument then.
async function instancePipelineConfig(documentId: string) {
  const { userId } = await prisma.document.findUniqueOrThrow({ where: { id: documentId }, select: { userId: true } });
  return getPipelineConfig(userId);
}

/** Same as reindexDocument in document-actions.ts, without the owner check: the admin acts on every user's documents. */
async function reindexDocument(documentId: string, pipelineConfig: () => Promise<PipelineConfig>): Promise<object | { error: string }> {
  try {
    const indexingJob = await prisma.$transaction(async (tx) => {
      const document = await tx.document.findUnique({ where: { id: documentId }, select: { id: true, indexingStatus: true } });

      if (!document) {
        return { error: "Document introuvable." };
      }

      if (document.indexingStatus === IndexingStatus.PENDING || document.indexingStatus === IndexingStatus.PROCESSING) {
        return { error: "Le document est déjà en cours d'indexation." };
      }

      // The chunks stay: the worker embeds them again or replaces them, as for a reindexing from the documents page.
      await tx.document.update({ where: { id: document.id }, data: { indexingStatus: IndexingStatus.PENDING } });

      return tx.indexingJob.create({ data: { documentId: document.id, status: JobStatus.QUEUED } });
    });

    if ("error" in indexingJob) {
      return indexingJob;
    }

    await enqueueIndexingJob(indexingJob.id, await pipelineConfig());

    return {};
  } catch (error) {
    console.error(`Admin reindexing failed (${documentId}):`, error);
    return { error: "Impossible de réindexer un document." };
  }
}
