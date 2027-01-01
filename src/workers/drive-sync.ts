import { Worker } from "bullmq";

import { prisma } from "@/lib/prisma";
import { runChanges, runFullSync } from "@/lib/knowledge/sync-engine";
import { createRedisConnection } from "@/lib/queue/redis";
import { DRIVE_SYNC_QUEUE, scheduleDriveSync, type DriveSyncJobData, type DriveSyncJobName } from "@/lib/queue/drive-sync";

const NAME = "Drive-Sync-Worker";

/**
 * The sync of the Drive folders (src/lib/knowledge). One job at a time: a source is never synced twice at once, nor
 * a user's changes while one of their sources is. A long full diff delays the others, which wait their turn.
 */
export function startDriveSyncWorker() {
  const worker = new Worker<DriveSyncJobData, void, DriveSyncJobName>(DRIVE_SYNC_QUEUE, async (job) => {
    if (job.name === "full" && job.data.sourceId) {
      await runFullSync(job.data.sourceId);
    } else if (job.name === "changes") {
      const users = await prisma.googleDriveConnection.findMany({
        where: { user: { knowledgeSources: { some: { syncEnabled: true } } } },
        select: { userId: true },
      });
      for (const { userId } of users) await runChanges(userId);
    } else if (job.name === "nightly") {
      const sources = await prisma.knowledgeSource.findMany({ where: { syncEnabled: true }, select: { id: true } });
      for (const { id } of sources) await runFullSync(id);
    }
  }, { connection: createRedisConnection(), concurrency: 1 });

  worker.on("failed", (job, error) => console.error(`[${NAME}] Job ${job?.id} failed:`, error));
  worker.on("error", (error) => console.error(`[${NAME}] Worker error:`, error));

  scheduleDriveSync().catch((error) => console.error(`[${NAME}] Scheduling failed:`, error));

  console.log(`[${NAME}] Started`);
}
