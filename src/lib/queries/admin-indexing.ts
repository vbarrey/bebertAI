// The indexing of every user, for the admins' Indexing page: the one place that crosses the per-user isolation.
// The callers check requireAdmin. Prisma only: no import of the BullMQ queue (tests load this file), the queueing
// of reindexDocument is given by its caller.

import { IndexingStatus, JobStatus, type Prisma } from "@prisma/client";

import { prisma, SERIALIZABLE } from "@/lib/prisma";
import { anyReading, chunkingSignature, IMAGE_FORMATS, type PipelineParameters, type VisionModel } from "@/lib/pipeline/parameters";

export type AdminIndexingJob = {
  id: string;
  status: JobStatus;
  errorMessage: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  document: { id: string; displayName: string; indexingStatus: IndexingStatus };
  user: { id: string; name: string; email: string };
};

// stale: the documents staleDocumentsWhere selects, the "Réindexer" button's; empty: the pages without content;
// unreadImages: the images unreadImagesWhere selects, the "Relire toutes les images" button's.
export type IndexingOverview = { counts: Record<IndexingStatus, number>; stale: number; empty: number; unreadImages: number; jobs: AdminIndexingJob[] };

// The signature of the chunks the pipeline makes now for the documents `where` selects (every document without it).
export type CurrentChunking = { signature: string; where?: Prisma.DocumentWhereInput };

const IMAGES: Prisma.DocumentWhereInput = { format: { in: [...IMAGE_FORMATS] } };

/**
 * The chunking the pipeline does now. The images also depend on their reading (getVisionModel): setting one makes the
 * images never read outdated, still searchable until their reindexing; changing it does not (sameChunking).
 */
export function currentChunking(parameters: Pick<PipelineParameters, "extraction" | "chunking">, vision?: VisionModel): CurrentChunking[] {
  return [
    { signature: chunkingSignature(parameters), where: { NOT: IMAGES } },
    { signature: chunkingSignature(parameters, IMAGE_FORMATS[0], vision), where: IMAGES },
  ];
}

/** The images no reading made the chunks of while the pipeline reads them: read by the next reindexing. */
export function staleImagesWhere(current: CurrentChunking[]): Prisma.DocumentWhereInput {
  return { AND: [IMAGES, staleDocumentsWhere(current)] };
}

/**
 * The documents to reindex: those whose vectors a pipeline change deleted (NEEDREINDEX), and the indexed ones whose
 * chunks were not made as the pipeline makes them now (new chunking code or parameters, chunkedWith unknown). Those stay
 * PROCESSED and searchable until their reindexing replaces their vectors: usersWithOnlyStaleVectors never counts them.
 */
export function staleDocumentsWhere(current: CurrentChunking[]): Prisma.DocumentWhereInput {
  return {
    OR: [
      { indexingStatus: IndexingStatus.NEEDREINDEX },
      ...current.map(({ signature, where = {} }) => {
        // Same as sameChunking: an image read by another reading is not stale.
        const reading = anyReading(signature);
        return {
          AND: [where, {
            indexingStatus: IndexingStatus.PROCESSED,
            OR: [
              { chunkedWith: null },
              { chunkedWith: { not: signature }, ...(reading ? { NOT: { chunkedWith: reading } } : {}) },
            ],
          }],
        };
      }),
    ],
  };
}

/**
 * The indexed images not read by the current reading ("Relire toutes les images"): read by another one, or never.
 * None when the pipeline reads no image.
 */
export function unreadImagesWhere(parameters: Pick<PipelineParameters, "extraction" | "chunking">, vision?: VisionModel): Prisma.DocumentWhereInput {
  if (!vision) return { id: { in: [] } };
  return {
    AND: [IMAGES, {
      indexingStatus: { in: [IndexingStatus.PROCESSED, IndexingStatus.NEEDREINDEX] },
      OR: [{ chunkedWith: null }, { chunkedWith: { not: chunkingSignature(parameters, IMAGE_FORMATS[0], vision) } }],
    }],
  };
}
export const FAILED_DOCUMENTS_WHERE: Prisma.DocumentWhereInput = {
  indexingStatus: { in: [IndexingStatus.FAILED, IndexingStatus.CANCELLED] },
};

const JOB_LIMIT = 100;

/** Every user's documents an extraction, chunking or embedding change sends back to indexing. */
export function countIndexedDocuments(): Promise<number> {
  return prisma.document.count({ where: { indexingStatus: { in: [IndexingStatus.PROCESSED, IndexingStatus.NEEDREINDEX] } } });
}

/** The number of documents in each indexing status, and the latest indexing jobs with their document and owner. */
export async function getIndexingOverview(current: CurrentChunking[], unreadImages: Prisma.DocumentWhereInput): Promise<IndexingOverview> {
  const [groups, stale, empty, unread, jobs] = await Promise.all([
    prisma.document.groupBy({ by: ["indexingStatus"], _count: { _all: true } }),
    prisma.document.count({ where: staleDocumentsWhere(current) }),
    prisma.document.count({ where: { emptyContent: true } }),
    prisma.document.count({ where: unreadImages }),
    prisma.indexingJob.findMany({
      orderBy: { createdAt: "desc" },
      take: JOB_LIMIT,
      select: {
        id: true,
        status: true,
        errorMessage: true,
        createdAt: true,
        startedAt: true,
        finishedAt: true,
        document: {
          select: { id: true, displayName: true, indexingStatus: true, user: { select: { id: true, name: true, email: true } } },
        },
      },
    }),
  ]);

  const counts = Object.fromEntries(Object.values(IndexingStatus).map((status) => [status, 0])) as Record<IndexingStatus, number>;

  for (const group of groups) {
    counts[group.indexingStatus] = group._count._all;
  }

  return {
    counts,
    stale,
    empty,
    unreadImages: unread,
    jobs: jobs.map(({ document: { user, ...document }, ...job }) => ({ ...job, document, user })),
  };
}

export type ReindexResult = { indexingJobId: string } | { error: string; unreachable?: true };

/**
 * Same as reindexDocument in document-actions.ts, without the owner check: the admin acts on every user's documents.
 * When `enqueue` fails (Redis down, config unreadable), the document gets its status back and the job fails: no
 * PENDING document is left that nothing would ever index.
 */
export async function reindexDocument(documentId: string, enqueue: (indexingJobId: string) => Promise<unknown>): Promise<ReindexResult> {
  let claimed: { id: string; previousStatus: IndexingStatus } | { error: string };

  try {
    claimed = await prisma.$transaction(async (tx) => {
      const document = await tx.document.findUnique({ where: { id: documentId }, select: { id: true, indexingStatus: true } });

      if (!document) {
        return { error: "Document introuvable." };
      }

      if (document.indexingStatus === IndexingStatus.PENDING || document.indexingStatus === IndexingStatus.PROCESSING) {
        return { error: "Le document est déjà en cours d'indexation." };
      }

      // The chunks stay: the worker embeds them again or replaces them, as for a reindexing from the documents page.
      await tx.document.update({ where: { id: document.id }, data: { indexingStatus: IndexingStatus.PENDING } });
      const job = await tx.indexingJob.create({ data: { documentId: document.id, status: JobStatus.QUEUED } });

      return { id: job.id, previousStatus: document.indexingStatus };
    }, SERIALIZABLE);
  } catch (error) {
    console.error(`Admin reindexing failed (${documentId}):`, error);
    return { error: "Impossible de réindexer un document." };
  }

  if ("error" in claimed) {
    return claimed;
  }

  try {
    await enqueue(claimed.id);
    return { indexingJobId: claimed.id };
  } catch (error) {
    console.error(`Admin reindexing could not be queued (${documentId}):`, error);

    await prisma
      .$transaction([
        prisma.document.update({ where: { id: documentId }, data: { indexingStatus: claimed.previousStatus } }),
        prisma.indexingJob.update({
          where: { id: claimed.id },
          data: { status: JobStatus.FAILED, errorMessage: "Mise en file d'indexation impossible.", finishedAt: new Date() },
        }),
      ])
      .catch((restoreError) => console.error(`Failed to restore document ${documentId}:`, restoreError));

    return { error: "Impossible de mettre les documents en file d'indexation.", unreachable: true };
  }
}
