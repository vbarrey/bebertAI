import { Queue } from "bullmq";

import { createRedisConnection } from "./redis";

export const DRIVE_SYNC_QUEUE = "drive-sync";

/**
 * "changes": every minute, the Changes API of each user with an enabled source; "nightly": a full diff of every
 * enabled source; "full": the full diff of one source (created, "Synchroniser maintenant", enabled again).
 */
export type DriveSyncJobName = "changes" | "nightly" | "full";
export type DriveSyncJobData = { sourceId?: string };

const globalForQueue = globalThis as unknown as { driveSyncQueue?: Queue<DriveSyncJobData, void, DriveSyncJobName> };

/** Created at its first use: the build imports the actions without Redis. One per process, like the indexing one. */
export function getDriveSyncQueue() {
  return (globalForQueue.driveSyncQueue ??= new Queue<DriveSyncJobData, void, DriveSyncJobName>(DRIVE_SYNC_QUEUE, {
    connection: createRedisConnection(),
    defaultJobOptions: { removeOnComplete: true, removeOnFail: 100 },
  }));
}

/**
 * Once per source: asked again while it waits, it is not queued twice. Asked while it runs, one more is queued after
 * it (the running one may have listed Drive before the change the user expects).
 */
export async function enqueueFullSync(sourceId: string) {
  const queue = getDriveSyncQueue();
  const jobId = `full-${sourceId}`;
  const existing = await queue.getJob(jobId);
  const state = existing ? await existing.getState() : null;

  // A finished job left in Redis would swallow the new one.
  if (state === "completed" || state === "failed") await existing!.remove();

  return queue.add("full", { sourceId }, {
    // The follow-up: one per minute at most.
    jobId: state === "active" ? `${jobId}-${Math.floor(Date.now() / 60_000)}` : jobId,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/** The repeatable jobs, set (or updated) by the worker at start-up. */
export async function scheduleDriveSync() {
  const queue = getDriveSyncQueue();
  await queue.upsertJobScheduler("changes", { every: 60_000 }, { name: "changes" });
  await queue.upsertJobScheduler("nightly", { pattern: "0 3 * * *" }, { name: "nightly" });
}
