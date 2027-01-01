"use server";

// The admins' indexing actions: they act on the documents of every user. Each export starts with requireAdmin.

import { revalidatePath } from "next/cache";
import { AIProviderSource, AIProviderType, type Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { getVisionModel } from "@/lib/pipeline/config";
import { dropStaleChunksCollections } from "@/lib/qdrant/collections";
import { FAILED_DOCUMENTS_WHERE, currentChunking, reindexDocument, staleDocumentsWhere, unreadImagesWhere } from "@/lib/queries/admin-indexing";
import { enqueueIndexingJob, getIndexingQueue } from "@/lib/queue/indexing";
import { pauseIndexing as pauseQueue, releaseGpu as releaseQueueGpu, resumeIndexing as resumeQueue } from "@/lib/queue/pause";
import type { LocalModelServer } from "@/lib/ai/local-models";
import { parseOpenAICompatibleConfig } from "@/lib/ai/openai-compatible/provider";
import { decryptApiKey } from "@/lib/ai/provider-access";
import { env } from "@/lib/env";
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

/** Indexes again every document whose vectors were deleted by a pipeline change, or whose chunks are outdated. */
export async function reindexStaleDocuments(): Promise<AdminIndexingResult> {
  await requireAdmin();

  // Collections a pipeline change failed to delete: their old vectors would mix with the new ones.
  try {
    await dropStaleChunksCollections();
  } catch (error) {
    console.error("Admin reindexing: stale collections not deleted:", error);
    return { queued: 0, error: "Les anciens vecteurs n'ont pas pu être supprimés (Qdrant injoignable) : réessayez." };
  }

  let where: Prisma.DocumentWhereInput;
  try {
    const { parameters } = await getPipelineConfig();
    where = staleDocumentsWhere(currentChunking(parameters, await getVisionModel(parameters.extraction)));
  } catch (error) {
    console.error("Admin reindexing: pipeline unreadable:", error);
    return { queued: 0, error: "Impossible de lire la configuration du pipeline." };
  }

  return reindexEach(await documentIds(where));
}

/**
 * Reads again, with the pipeline's current reading, every indexed image another reading made the chunks of, or none:
 * a change of reading does not on its own (sameChunking). Their signature is forgotten so that the worker reads them.
 */
export async function rereadImages(): Promise<AdminIndexingResult> {
  await requireAdmin();

  try {
    await dropStaleChunksCollections();
  } catch (error) {
    console.error("Admin image reading: stale collections not deleted:", error);
    return { queued: 0, error: "Les anciens vecteurs n'ont pas pu être supprimés (Qdrant injoignable) : réessayez." };
  }

  let ids: string[];
  try {
    const { parameters } = await getPipelineConfig();
    ids = await documentIds(unreadImagesWhere(parameters, await getVisionModel(parameters.extraction)));
  } catch (error) {
    console.error("Admin image reading: pipeline unreadable:", error);
    return { queued: 0, error: "Impossible de lire la configuration du pipeline." };
  }

  await prisma.document.updateMany({ where: { id: { in: ids } }, data: { chunkedWith: null } });
  return reindexEach(ids);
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

/**
 * One after the other (serializable transactions, src/lib/prisma.ts). Each job reads the pipeline once its document is PENDING, like the other
 * paths that enqueue: a pipeline change saved meanwhile either sees it PENDING and is refused, or is the one read.
 */
async function reindexEach(documentIds: string[]): Promise<AdminIndexingResult> {
  // Read first to stop early on an unreadable pipeline.
  try {
    await getPipelineConfig();
  } catch (error) {
    console.error("Admin reindexing: pipeline unreadable:", error);
    return { queued: 0, error: "Impossible de lire la configuration du pipeline." };
  }

  let queued = 0;
  let error: string | undefined;

  for (const documentId of documentIds) {
    const result = await reindexDocument(documentId, async (jobId) => enqueueIndexingJob(jobId, await getPipelineConfig()));

    if (!("error" in result)) queued++;
    else {
      error ??= result.error;
      // The queue or the config is out of reach: the next documents would fail the same way.
      if (result.unreachable) break;
    }
  }

  revalidatePath("/admin/indexation");
  revalidatePath("/knowledgebase", "layout");
  revalidatePath("/projects/[projectId]", "page");

  return error ? { queued, error } : { queued };
}

/** Ollama of OLLAMA_URL, and the enabled local OpenAI-compatible servers (vLLM), at their root: no /v1. */
async function localModelServers(): Promise<LocalModelServer[]> {
  const providers = await prisma.aIProvider.findMany({
    where: { type: AIProviderType.OPENAI_COMPATIBLE, source: AIProviderSource.LOCAL, enabled: true },
  });
  const servers: LocalModelServer[] = providers.flatMap((provider) => {
    try {
      const { baseUrl, apiKey } = parseOpenAICompatibleConfig(decryptApiKey(provider.configuration));
      return [{ name: provider.name, kind: "vllm" as const, url: baseUrl.replace(/\/v1$/, ""), apiKey }];
    } catch {
      return [];
    }
  });
  return env.OLLAMA_URL ? [{ name: "Ollama local", kind: "ollama", url: env.OLLAMA_URL.replace(/\/$/, "") }, ...servers] : servers;
}

type PauseResult = { error?: string };

function pauseError(error: unknown): PauseResult {
  console.error("Indexing pause:", error);
  return { error: "File d'indexation injoignable (Redis) : réessayez." };
}

/** The soft pause: the jobs being run finish, the others wait, the models stay loaded. */
export async function pauseIndexing(): Promise<PauseResult> {
  await requireAdmin();
  try {
    await pauseQueue(getIndexingQueue());
  } catch (error) {
    return pauseError(error);
  }
  revalidatePath("/admin/indexation");
  return {};
}

/** The full pause, called again by the page while jobs are active: see releaseGpu in src/lib/queue/pause.ts. */
export async function releaseGpu(): Promise<PauseResult & { active?: number; failures?: string[] }> {
  await requireAdmin();
  try {
    const result = await releaseQueueGpu(getIndexingQueue(), await localModelServers());
    revalidatePath("/admin/indexation");
    return result;
  } catch (error) {
    return pauseError(error);
  }
}

/** Wakes up the local models, then resumes the indexing. */
export async function resumeIndexing(): Promise<PauseResult> {
  await requireAdmin();
  let failures: string[];
  try {
    failures = await resumeQueue(getIndexingQueue(), await localModelServers());
  } catch (error) {
    return pauseError(error);
  }
  revalidatePath("/admin/indexation");
  return failures.length > 0 ? { error: `${failures.join(" ")} L'indexation reste en pause.` } : {};
}
