// The progress of the indexing, for the iPhone widget: counts only, never a name, an error message nor a user.
// Public like the rest of /api/health (src/proxy.ts): the widget has no session, and must hold no key.
// Usage: GET /api/health/indexing

import { IndexingStatus, JobStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { getIndexingQueue } from "@/lib/queue/indexing";
import { getIndexingPause } from "@/lib/queue/pause";

// Reads the database at each request, never at build time.
export const dynamic = "force-dynamic";

// Anyone can call it: the same answer is served this long, whatever the number of calls.
const CACHE_MS = 15_000;
const HOURS = 24;
const FORMAT_LIMIT = 6;

async function readProgress() {
  const now = Date.now();

  const [groups, finished, pause] = await Promise.all([
    prisma.document.groupBy({ by: ["format", "indexingStatus"], _count: { _all: true } }),
    // finishedAt is a timestamp without time zone, written in UTC by Prisma.
    prisma.$queryRaw<{ ago: number; count: number }[]>`
      SELECT floor(extract(epoch FROM ((now() AT TIME ZONE 'UTC') - "finishedAt")) / 3600)::int AS "ago", count(*)::int AS "count"
      FROM "IndexingJob"
      WHERE "status"::text = ${JobStatus.COMPLETED} AND "finishedAt" > (now() AT TIME ZONE 'UTC') - interval '24 hours'
      GROUP BY 1`,
    // Redis out of reach: the widget shows the rest.
    getIndexingPause(getIndexingQueue()).catch((error) => {
      console.error("Indexing pause unreadable:", error);
      return null;
    }),
  ]);

  const counts: Partial<Record<IndexingStatus, number>> = {};
  const formats = new Map<string, { name: string; total: number; indexed: number }>();

  for (const { format, indexingStatus, _count } of groups) {
    const count = _count._all;
    counts[indexingStatus] = (counts[indexingStatus] ?? 0) + count;

    const entry = formats.get(format) ?? { name: format, total: 0, indexed: 0 };
    entry.total += count;
    if (indexingStatus === IndexingStatus.PROCESSED) entry.indexed += count;
    formats.set(format, entry);
  }

  // Oldest hour first; the last one is the past 60 minutes.
  const hourly = Array<number>(HOURS).fill(0);
  for (const { ago, count } of finished) {
    hourly[HOURS - 1 - Math.min(HOURS - 1, Math.max(0, ago))] += count;
  }

  return {
    at: new Date(now).toISOString(),
    total: [...formats.values()].reduce((sum, { total }) => sum + total, 0),
    indexed: counts.PROCESSED ?? 0,
    failed: (counts.FAILED ?? 0) + (counts.CANCELLED ?? 0),
    stale: counts.NEEDREINDEX ?? 0,
    // null: Redis out of reach.
    queue: pause && {
      paused: pause.paused,
      gpuReleased: pause.gpuReleased !== null,
      waiting: pause.pending,
      active: pause.active,
    },
    lastHour: hourly[HOURS - 1],
    hourly,
    formats: [...formats.values()].sort((a, b) => b.total - a.total).slice(0, FORMAT_LIMIT),
  };
}

let cached: { until: number; progress: ReturnType<typeof readProgress> } | undefined;

export async function GET() {
  if (!cached || cached.until < Date.now()) {
    cached = { until: Date.now() + CACHE_MS, progress: readProgress() };
  }

  try {
    return Response.json(await cached.progress, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    cached = undefined;
    console.error("Indexing progress unreadable:", error);
    return Response.json({ error: "Avancement de l'indexation illisible." }, { status: 503 });
  }
}
