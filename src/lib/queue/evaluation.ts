import { Queue } from "bullmq";

import { createRedisConnection } from "./redis";

export const EVALUATION_QUEUE = "evaluation";

// A set whose questions to write, or an evaluation to run.
export type EvaluationJobData = { setId: string } | { runId: string };

const globalForQueue = globalThis as unknown as { evaluationQueue?: Queue<EvaluationJobData> };

/** Created at its first use: the build imports the actions without Redis. */
function getEvaluationQueue() {
  return (globalForQueue.evaluationQueue ??= new Queue<EvaluationJobData>(EVALUATION_QUEUE, { connection: createRedisConnection() }));
}

/** No retry: a failed generation tells why, the admin deletes the set and draws another. */
export function enqueueEvalSetGeneration(setId: string) {
  return getEvaluationQueue().add("generate", { setId }, { jobId: `generate-${setId}`, removeOnComplete: true, removeOnFail: true });
}

/** No retry: a failed evaluation tells why, the admin runs it again. */
export function enqueueEvalRun(runId: string) {
  return getEvaluationQueue().add("run", { runId }, { jobId: `run-${runId}`, removeOnComplete: true, removeOnFail: true });
}
