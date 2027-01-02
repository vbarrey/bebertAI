import { EvalQuestionStatus, JobStatus, MessageRole, type EvalRunScope, type Message, type MessageAttachment, type Prisma } from "@prisma/client";

import { SourceRegistry } from "@/lib/ai/agent/tools";
import { generateAssistantResponse } from "@/lib/ai/chat/engine";
import { userErrorMessage } from "@/lib/ai/chat/error-message";
import { mapWithConcurrency } from "@/lib/concurrency";
import { PipelineParametersSchema } from "@/lib/pipeline/parameters";
import { prisma } from "@/lib/prisma";

import { AnthropicProvider } from "@/lib/ai/anthropic/provider";
import type { TokenUsage } from "@/lib/ai/types";

import { seededRandom, shuffle } from "./corpus";
import { addUsage, NO_USAGE, usageCost } from "./cost";
import { getJudgeClient, JUDGE_MODEL } from "./generate";
import { judgeRequest, parseMarks } from "./judge";
import { measureTurn, summarize } from "./measures";
import { EvalTurnsSchema, type EvalTurn, type ExcerptTrace, type ResultTurn, type ToolTrace } from "./types";

// Questions answered at once: each turn is a generation with tools.
const CONCURRENCY = 3;
// How often the judging batch is checked: it usually ends within the hour.
const BATCH_POLL_MS = 30_000;
export const QUICK_SIZE = 40;
// Questions failing in a row before the run stops: the provider is out of reach, or out of credit.
const MAX_FAILURES_IN_A_ROW = 5;
export const CONVERSATION_TITLE = "Évaluation en cours";

type Question = { id: string; holdout: boolean; position: number };

/** The questions of a scope among the validated ones; QUICK is always the same 40 work questions of the set. */
export function selectQuestions<T extends Question>(validated: readonly T[], scope: EvalRunScope): T[] {
  const sorted = [...validated].sort((a, b) => a.position - b.position);
  switch (scope) {
    case "ALL": return sorted;
    case "TRAIN": return sorted.filter((question) => !question.holdout);
    case "HOLDOUT": return sorted.filter((question) => question.holdout);
    case "QUICK": return shuffle(sorted.filter((question) => !question.holdout), seededRandom(1)).slice(0, QUICK_SIZE);
  }
}

/** A message of the history given to the engine, as the chat reads it from the database. */
function message(role: MessageRole, content: string): Message & { attachments: MessageAttachment[] } {
  return { id: "", conversationId: "", role, content, status: "COMPLETED", sources: null, createdAt: new Date(), updatedAt: new Date(), attachments: [] };
}

/** Asks each turn through the chat's own path, the earlier turns being the answers the system really gave. */
async function answerTurns(turns: EvalTurn[], context: { conversationId: string; userId: string; parameters: Prisma.JsonValue }): Promise<Omit<ResultTurn, "judge">[]> {
  const parameters = PipelineParametersSchema.parse(context.parameters);
  const history: (Message & { attachments: MessageAttachment[] })[] = [];
  const results: Omit<ResultTurn, "judge">[] = [];

  for (const turn of turns) {
    history.push(message(MessageRole.USER, turn.question));
    const sources = new SourceRegistry();
    const tools: ToolTrace[] = [];
    let usage: TokenUsage = NO_USAGE;
    let answer = "";
    let firstPass: number | null = null;
    const start = performance.now();

    for await (const event of generateAssistantResponse({
      conversationId: context.conversationId,
      userId: context.userId,
      message: turn.question,
      history,
      evaluation: {
        parameters,
        sources,
        onToolCall: (call) => tools.push({ name: call.name, input: call.input }),
        onUsage: (request) => { usage = addUsage(usage, request); },
      },
    })) {
      if (event.type === "content") answer += event.content;
      else if (event.type === "content_reset") answer = "";
      // The first pass is in the registry once the context is built, before any tool.
      else if (event.type === "step" && event.step.key === "BUILDING_CONTEXT") firstPass ??= sources.excerpts.length;
      else if (event.type === "error") throw new Error(event.message);
    }

    const excerpts: ExcerptTrace[] = sources.excerpts.map((excerpt, index) => ({
      number: index + 1,
      documentId: excerpt.documentId,
      documentName: excerpt.documentName,
      page: excerpt.chunkPage,
      // Whole: the judge checks the answer against what the model read.
      text: excerpt.text,
    }));
    const first = Math.min(firstPass ?? 0, excerpts.length);
    results.push({
      turn,
      answer,
      excerpts,
      firstPass: first,
      tools,
      durationMs: Math.round(performance.now() - start),
      usage,
      measures: measureTurn({ turn, answer, excerpts, firstPass: first, tools }),
    });
    history.push(message(MessageRole.ASSISTANT, answer));
  }

  return results;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs an evaluation in two steps. First each question of its scope is answered through the chat's path with the run's
 * pipeline, in a conversation of the set's project (its documents only), and measured; a question that fails is kept
 * with its error, and the run stops after MAX_FAILURES_IN_A_ROW, or when an admin stops it. Then Claude Opus judges all
 * the answers in one Message Batch (half price): a worker restarted meanwhile waits for the same batch.
 */
export async function runEvalRun(runId: string): Promise<void> {
  const run = await prisma.evalRun.findUnique({ where: { id: runId }, include: { set: true } });
  if (!run || (run.status !== JobStatus.QUEUED && run.status !== JobStatus.RUNNING)) return;

  try {
    const judge = await getJudgeClient();
    if (!(judge instanceof AnthropicProvider)) throw new Error("Le juge doit passer par un fournisseur Anthropic (lots de requêtes).");

    let batchId = run.batchId;
    if (!batchId) {
      const answered = await answerAll(run.id, run.set, run.scope, run.parameters);
      if (answered === "cancelled") return finish(runId, JobStatus.CANCELLED);
      batchId = await submitJudging(judge, runId);
    }
    if (!await awaitJudging(judge, runId, batchId)) return finish(runId, JobStatus.CANCELLED);
    await finish(runId, JobStatus.COMPLETED);
  } catch (error) {
    console.error(`Evaluation ${runId} failed:`, error);
    await prisma.evalRun.update({ where: { id: runId }, data: { status: JobStatus.FAILED, finishedAt: new Date(), errorMessage: userErrorMessage(error, true) } });
  }
}

/** The answers of every question, stored unjudged; "cancelled" when an admin stopped the run meanwhile. */
async function answerAll(
  runId: string,
  set: { userId: string; projectId: string; id: string },
  scope: EvalRunScope,
  parameters: Prisma.JsonValue,
): Promise<"done" | "cancelled"> {
  // Left by a run the worker stopped mid-way.
  await prisma.conversation.deleteMany({ where: { projectId: set.projectId, title: CONVERSATION_TITLE, messages: { none: {} } } });
  // A job run again after the worker stopped while answering (BullMQ stalled job) starts over.
  await prisma.evalResult.deleteMany({ where: { runId } });
  const validated = await prisma.evalQuestion.findMany({ where: { setId: set.id, status: EvalQuestionStatus.VALIDATED } });
  const questions = selectQuestions(validated, scope);
  if (questions.length === 0) throw new Error("Aucune question validée dans cette sélection.");
  await prisma.evalRun.update({ where: { id: runId }, data: { status: JobStatus.RUNNING, progress: 0, total: questions.length } });

  const conversationId = (await prisma.conversation.create({ data: { userId: set.userId, projectId: set.projectId, title: CONVERSATION_TITLE } })).id;
  const context = { conversationId, userId: set.userId, parameters };
  let failuresInARow = 0;
  let stopped = false;

  try {
    await mapWithConcurrency(questions, CONCURRENCY, async (question) => {
      if (stopped) return;
      const { status } = await prisma.evalRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true } });
      if (status === JobStatus.CANCELLED) {
        stopped = true;
        return;
      }

      let turns: ResultTurn[] = [];
      let error: string | null = null;
      try {
        turns = (await answerTurns(EvalTurnsSchema.parse(question.turns), context)).map((turn) => ({ ...turn, judge: null }));
        failuresInARow = 0;
      } catch (failure) {
        console.error(`Evaluation ${runId}, question ${question.id}:`, failure);
        error = userErrorMessage(failure, true);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) throw new Error(`${MAX_FAILURES_IN_A_ROW} questions en échec d'affilée, dernière erreur : ${error}`);
      }

      await prisma.evalResult.create({ data: { runId, questionId: question.id, turns: turns as Prisma.InputJsonValue, error } });
      await prisma.evalRun.update({ where: { id: runId }, data: { progress: { increment: 1 } } });
    });
  } finally {
    await prisma.conversation.delete({ where: { id: conversationId } }).catch(() => {});
  }
  return stopped ? "cancelled" : "done";
}

/** Sends the judging of every answered question as one batch, remembered on the run. */
async function submitJudging(judge: AnthropicProvider, runId: string): Promise<string> {
  const results = await prisma.evalResult.findMany({ where: { runId, error: null }, include: { question: { select: { category: true } } } });
  const documentIds = [...new Set(results.flatMap((result) => (result.turns as ResultTurn[]).flatMap((turn) => turn.turn.documentIds)))];
  const documentNames = Object.fromEntries((await prisma.document.findMany({
    where: { id: { in: documentIds } },
    select: { id: true, displayName: true },
  })).map((document) => [document.id, document.displayName]));

  const batchId = await judge.createBatch(results.map((result) => ({
    id: result.id,
    input: judgeRequest(result.question.category, result.turns as ResultTurn[], documentNames),
  })));
  await prisma.evalRun.update({ where: { id: runId }, data: { batchId } });
  return batchId;
}

/** Waits for the judging batch and writes the marks on each result; false when an admin stopped the run meanwhile. */
async function awaitJudging(judge: AnthropicProvider, runId: string, batchId: string): Promise<boolean> {
  for (;;) {
    const { status } = await prisma.evalRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true } });
    if (status === JobStatus.CANCELLED) {
      await judge.cancelBatch(batchId);
      return false;
    }
    const marks = await judge.batchResults(batchId);
    if (!marks) {
      await sleep(BATCH_POLL_MS);
      continue;
    }

    let usage = NO_USAGE;
    const results = await prisma.evalResult.findMany({ where: { runId, error: null } });
    for (const result of results) {
      const turns = result.turns as ResultTurn[];
      const answer = marks.get(result.id);
      let error: string | null = null;
      let judged = turns;
      if (!answer) error = "Jugement absent du lot.";
      else if ("error" in answer) error = `Jugement impossible : ${answer.error}`;
      else {
        usage = addUsage(usage, answer.usage);
        try {
          const parsed = parseMarks(answer.text, turns.length);
          judged = turns.map((turn, index) => ({ ...turn, judge: parsed[index]! }));
        } catch (failure) {
          error = `Jugement illisible : ${(failure as Error).message}`;
        }
      }
      await prisma.evalResult.update({ where: { id: result.id }, data: { turns: judged as Prisma.InputJsonValue, error } });
    }
    await prisma.evalRun.update({ where: { id: runId }, data: { summary: { judgeUsage: usage } as Prisma.InputJsonValue } });
    return true;
  }
}

/** Sums the run up from its results (with what it cost) and closes it. */
async function finish(runId: string, status: JobStatus): Promise<void> {
  const run = await prisma.evalRun.findUniqueOrThrow({ where: { id: runId }, select: { parameters: true, summary: true } });
  const results = await prisma.evalResult.findMany({ where: { runId }, include: { question: { select: { category: true } } } });
  const answerUsage = results.flatMap((result) => (result.turns as ResultTurn[])).reduce((total, turn) => addUsage(total, turn.usage ?? NO_USAGE), NO_USAGE);
  const judgeUsage = (run.summary as { judgeUsage?: TokenUsage } | null)?.judgeUsage ?? NO_USAGE;
  const generationModel = PipelineParametersSchema.parse(run.parameters).generation.modelName;

  const summary = {
    ...summarize(results.map((result) => ({ category: result.question.category, turns: result.error ? null : result.turns as ResultTurn[] }))),
    cost: {
      answers: { usage: answerUsage, dollars: usageCost(generationModel, answerUsage) },
      judge: { usage: judgeUsage, dollars: usageCost(JUDGE_MODEL, judgeUsage, { batch: true }) },
    },
  };
  await prisma.evalRun.update({ where: { id: runId }, data: { status, finishedAt: new Date(), summary: summary as Prisma.InputJsonValue } });
}
