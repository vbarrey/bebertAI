// The pause of the indexing ("/admin/indexation"). BullMQ's pause is global and kept in Redis: the worker finishes
// its active jobs and takes no other one, the queued ones keep their place, and new ones are queued without being run.
// The full pause then frees the GPU of the local models: marked by a key beside the queue's, with what failed.
// The queue is given by the caller: tests run on a fake one.

import type { Queue } from "bullmq";

import { releaseLocalModels, wakeLocalModels, type LocalModelServer } from "@/lib/ai/local-models";

type Redis = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(key: string): Promise<unknown>;
};
export type PauseQueue = Pick<Queue, "pause" | "resume" | "isPaused" | "getJobCounts" | "toKey"> & {
  getBackend(): { client: Promise<Redis> };
};

export type IndexingPause = {
  paused: boolean;
  // null: the GPU was not released.
  gpuReleased: { failures: string[] } | null;
  // Jobs waiting to run, and being run.
  pending: number;
  active: number;
};

export function pauseLabel(pause: IndexingPause): string {
  if (!pause.paused) return "En cours";
  return pause.gpuReleased ? "En pause, GPU libéré" : "En pause";
}

const gpuKey = (queue: PauseQueue) => queue.toKey("gpu-released");

export async function getIndexingPause(queue: PauseQueue): Promise<IndexingPause> {
  const [paused, counts, released] = await Promise.all([
    queue.isPaused(),
    queue.getJobCounts("wait", "prioritized", "delayed", "active"),
    queue.getBackend().client.then((redis) => redis.get(gpuKey(queue))),
  ]);
  return {
    paused,
    gpuReleased: paused && released ? { failures: JSON.parse(released) } : null,
    pending: counts.wait + counts.prioritized + counts.delayed,
    active: counts.active,
  };
}

/** The soft pause: the models stay loaded. */
export async function pauseIndexing(queue: PauseQueue) {
  await queue.pause();
}

/**
 * The full pause: pauses, then, once no job is active any more, frees the GPU. Returns the active jobs to wait for
 * (the caller calls again), or what could not free the GPU.
 */
export async function releaseGpu(queue: PauseQueue, servers: LocalModelServer[]): Promise<{ active: number } | { failures: string[] }> {
  await queue.pause();
  // A job taken before the pause would call a sleeping model and fail.
  const { active } = await queue.getJobCounts("active");
  if (active > 0) return { active };

  const failures = await releaseLocalModels(servers);
  await (await queue.getBackend().client).set(gpuKey(queue), JSON.stringify(failures));
  return { failures };
}

/** Wakes up the sleeping models, then resumes; stays paused while one sleeps (the messages, for the admin). */
export async function resumeIndexing(queue: PauseQueue, servers: LocalModelServer[]): Promise<string[]> {
  const failures = await wakeLocalModels(servers);
  if (failures.length > 0) return failures;

  await queue.resume();
  await (await queue.getBackend().client).del(gpuKey(queue));
  return [];
}
