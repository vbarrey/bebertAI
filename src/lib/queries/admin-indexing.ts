// The indexing of every user, for the admins' Indexing page: the one place that crosses the per-user isolation.
// The callers check requireAdmin. Prisma only: no import of the BullMQ queue (tests load this file).

import { IndexingStatus, type JobStatus, type Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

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

export type IndexingOverview = { counts: Record<IndexingStatus, number>; jobs: AdminIndexingJob[] };

export const STALE_DOCUMENTS_WHERE: Prisma.DocumentWhereInput = { indexingStatus: IndexingStatus.NEEDREINDEX };
export const FAILED_DOCUMENTS_WHERE: Prisma.DocumentWhereInput = {
  indexingStatus: { in: [IndexingStatus.FAILED, IndexingStatus.CANCELLED] },
};

const JOB_LIMIT = 100;

/** The number of documents in each indexing status, and the latest indexing jobs with their document and owner. */
export async function getIndexingOverview(): Promise<IndexingOverview> {
  const [groups, jobs] = await Promise.all([
    prisma.document.groupBy({ by: ["indexingStatus"], _count: { _all: true } }),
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
    jobs: jobs.map(({ document: { user, ...document }, ...job }) => ({ ...job, document, user })),
  };
}
