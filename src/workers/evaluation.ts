import { Worker } from "bullmq";

import { runEvalSetGeneration } from "@/lib/evaluation/generate";
import { runEvalRun } from "@/lib/evaluation/run";
import { createRedisConnection } from "@/lib/queue/redis";
import { EVALUATION_QUEUE, type EvaluationJobData } from "@/lib/queue/evaluation";

const NAME = "Evaluation-Worker";

/** One set or evaluation at a time: each runs its own calls in parallel. */
export function startEvaluationWorker() {
  const worker = new Worker<EvaluationJobData>(EVALUATION_QUEUE, (job) => ("runId" in job.data ? runEvalRun(job.data.runId) : runEvalSetGeneration(job.data.setId)), {
    connection: createRedisConnection(),
    concurrency: 1,
    // A generation or an evaluation lasts minutes: its lock is renewed while it runs, it is run again only if the worker stopped.
    lockDuration: 5 * 60 * 1000,
  });

  worker.on("failed", (job, error) => console.error(`[${NAME}] Job ${job?.id} failed:`, error));
  worker.on("error", (error) => console.error(`[${NAME}] Worker error:`, error));

  console.log(`[${NAME}] Started`);
}
