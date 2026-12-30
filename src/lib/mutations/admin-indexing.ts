"use server";

// The admins' indexing actions: they act on the documents of every user. Each export starts with requireAdmin.

import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import type { PipelineConfig } from "@/lib/pipeline/config";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { FAILED_DOCUMENTS_WHERE, STALE_DOCUMENTS_WHERE, reindexDocument } from "@/lib/queries/admin-indexing";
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
    const result = await reindexDocument(documentId, async (jobId) =>
      enqueueIndexingJob(jobId, (config ??= await instancePipelineConfig(documentId))),
    );

    if (!("error" in result)) queued++;
    else {
      error ??= result.error;
      // The queue or the config is out of reach: the next documents would fail the same way.
      if (result.unreachable) break;
    }
  }

  revalidatePath("/admin/indexation");
  revalidatePath("/documents");
  revalidatePath("/projects/[projectId]", "page");

  return error ? { queued, error } : { queued };
}

// The only call to change once the instance config is merged: getPipelineConfig() takes no argument then.
async function instancePipelineConfig(documentId: string) {
  const { userId } = await prisma.document.findUniqueOrThrow({ where: { id: documentId }, select: { userId: true } });
  return getPipelineConfig(userId);
}
