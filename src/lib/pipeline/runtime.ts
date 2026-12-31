import { getVisionModel, PipelineConfig } from "./config";
import { defaultPipelineParameters } from "./default";
import { pipelineCapabilities } from "./capabilities";
import { PipelineParametersSchema, PipelineParameters, requiresImageReindex, requiresReindex } from "./parameters";
import { prisma } from "@/lib/prisma";
import { deleteChunksCollection } from "@/lib/qdrant/collections";
import { flagIndexedDocumentsForReindex } from "@/lib/mutations/document";
import { currentChunking, staleImagesWhere, unreadImagesWhere } from "@/lib/queries/admin-indexing";
import { BundleJobKind, IndexingStatus, JobStatus } from "@prisma/client";
import { listInstalledOcrLanguages } from "@/lib/rag/indexing/ocr";
import { z } from "zod";

// The instance's single pipeline row.
const ID = 1;

/**
 * The instance's pipeline, read from the database every time: no copy kept in memory, which the pages, the routes
 * and the worker would each hold on their own and see go stale. The indexing jobs carry the configuration they were
 * enqueued with.
 */
export async function getPipelineConfig(): Promise<PipelineConfig> {
  const stored = await prisma.pipelineParameters.findUnique({ where: { id: ID } });

  const parameters = parseParameters(stored?.parameters ?? defaultPipelineParameters);

  // Stored from the first read: a new pipeline starts with its generation and embedding steps unset.
  if (!stored) {
    // An upsert: two first reads at once (the page and a route) would create it twice.
    await prisma.pipelineParameters.upsert({
      where: { id: ID },
      create: { id: ID, parameters: JSON.stringify(parameters) },
      update: {},
    });
  }

  return { parameters, capabilities: pipelineCapabilities };
}

/**
 * Admin only (callers check). Embedding/extraction/chunking change: refused while any document of any user is
 * PENDING/PROCESSING or a bundle import is QUEUED/RUNNING; then every PROCESSED document is flagged NEEDREINDEX and
 * every user's collection deleted. Nothing is enqueued: the admin starts it from /admin/indexation.
 * A change of the images' reading only makes the images never read outdated (staleImagesWhere): they stay PROCESSED
 * and searchable, and the admin's reindexing reads them. The images read otherwise are not read again
 * (sameChunking), unless the admin asks it (rereadImages).
 * A step on a provider gone since does not block saving the others: getPipelineProvider says so when it runs.
 * The check is safe because every path that enqueues writes PENDING first, then reads the configuration.
 * Returns the configuration saved, with the number of collections Qdrant failed to delete, of images to read and of
 * images read by another reading.
 */
export async function updatePipelineParameters(parameters: unknown): Promise<PipelineConfig & { collectionsLeft: number; imagesToReindex: number; imagesReadOtherwise: number; imageReadingChanged: boolean }> {
  const current = await getPipelineConfig();

  const validatedParameters = parseParameters(parameters);

  // Checked on save only: stored parameters must still load if a language is removed later.
  const { ocrEnabled, ocrLanguages } = validatedParameters.extraction;

  if (ocrEnabled) {
    const installed = await listInstalledOcrLanguages();
    const missing = ocrLanguages.filter((language) => !installed.includes(language));

    if (missing.length > 0) {
      throw new Error(`Langues OCR non installées pour Tesseract : ${missing.join(", ")}.`);
    }
  }

  const reindex = requiresReindex(current.parameters, validatedParameters);

  // Checked in the transaction that saves: a document enqueued meanwhile cannot slip between the check and the save.
  await prisma.$transaction(async (tx) => {
    if (reindex) {
      // No document goes PENDING and no bundle import starts until this commits: the writes already under way are
      // committed first and counted below, the later ones wait and then read the new parameters.
      await tx.$executeRaw`LOCK TABLE "Document", "BundleJob" IN SHARE MODE`;
      // A running job, or a bundle import, uses the parameters it was enqueued with and would end up indexed with
      // the old ones.
      const indexing = await tx.document.count({ where: { indexingStatus: { in: [IndexingStatus.PENDING, IndexingStatus.PROCESSING] } } });
      if (indexing > 0) {
        throw new Error(`${indexing} document(s) en cours d'indexation : attendez la fin avant de modifier ces paramètres.`);
      }
      if (await tx.bundleJob.count({ where: { kind: BundleJobKind.IMPORT, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } } }) > 0) {
        throw new Error("Un import de documents est en cours : attendez la fin avant de modifier ces paramètres.");
      }
    }

    await tx.pipelineParameters.update({ where: { id: ID }, data: { parameters: JSON.stringify(validatedParameters) } });
    if (reindex) await flagIndexedDocumentsForReindex(null, tx);
  });

  const collectionsLeft = reindex ? await deleteStaleCollections() : 0;
  let imagesToReindex = 0;
  let imagesReadOtherwise = 0;
  const imageReadingChanged = !reindex && requiresImageReindex(current.parameters, validatedParameters);
  if (imageReadingChanged) {
    const vision = await getVisionModel(validatedParameters.extraction);
    imagesToReindex = await prisma.document.count({ where: staleImagesWhere(currentChunking(validatedParameters, vision)) });
    // None without a reading: the images read are then stale, indexed again from their name and metadata.
    imagesReadOtherwise = Math.max(0, await prisma.document.count({ where: unreadImagesWhere(validatedParameters, vision) }) - imagesToReindex);
  }

  return { ...current, parameters: validatedParameters, collectionsLeft, imagesToReindex, imagesReadOtherwise, imageReadingChanged };
}

/**
 * Every vector is stale, including leftovers of failed runs; the worker recreates each collection with the new
 * embedding dimension. Run once the documents are flagged: a collection that fails to go belongs to a user without
 * indexed document, so dropStaleChunksCollections deletes it before the admin's reindexing, or at the next start.
 * Users without documents have no vector: Qdrant is not needed to choose the first embedding model.
 * Returns the number of collections that failed to go.
 */
async function deleteStaleCollections(): Promise<number> {
  const owners = await prisma.document.findMany({ distinct: ["userId"], select: { userId: true } });
  let failed = 0;

  for (const { userId } of owners) {
    // Checked again just before: a document of the user indexed since (a slow Qdrant) has fresh vectors.
    const live = await prisma.document.count({
      where: { userId, indexingStatus: { in: [IndexingStatus.PROCESSED, IndexingStatus.PENDING, IndexingStatus.PROCESSING] } },
    });
    if (live > 0) continue;

    try {
      await deleteChunksCollection(userId);
    } catch (error) {
      failed++;
      console.error(`Collection de l'utilisateur ${userId} non supprimée :`, error);
    }
  }

  return failed;
}

function parseParameters(parameters: unknown): PipelineParameters {
  try {
    const rawParameters =
      typeof parameters === "string" ? JSON.parse(parameters) : parameters;

    return PipelineParametersSchema.parse(rawParameters);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error("Unable to parse pipeline parameters JSON.", {
        cause: error,
      });
    }

    if (error instanceof z.ZodError) {
      throw new Error("Unable to validate pipeline parameters.", {
        cause: error,
      });
    }

    throw new Error("Unexpected error while parsing pipeline parameters.", {
      cause: error,
    });
  }
}
