import { EvalQuestionStatus, JobStatus, MessageRole, type EvalRunScope, type Message, type MessageAttachment, type Prisma } from "@prisma/client";

import { SourceRegistry } from "@/lib/ai/agent/tools";
import { generateAssistantResponse } from "@/lib/ai/chat/engine";
import { userErrorMessage } from "@/lib/ai/chat/error-message";
import { mapWithConcurrency } from "@/lib/concurrency";
import { PipelineParametersSchema } from "@/lib/pipeline/parameters";
import { prisma } from "@/lib/prisma";

import { seededRandom, shuffle } from "./corpus";
import { getJudgeClient } from "./generate";
import { judgeTurns } from "./judge";
import { measureTurn, summarize } from "./measures";
import { EvalTurnsSchema, type EvalTurn, type ExcerptTrace, type ResultTurn, type ToolTrace } from "./types";

// Questions answered at once: each turn is a generation with tools, then the judge.
const CONCURRENCY = 3;
export const QUICK_SIZE = 40;
// Text of an excerpt kept in a result: what the judge reads, and the page shows.
const STORED_EXCERPT_CHARS = 1500;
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
    let answer = "";
    let firstPass: number | null = null;
    const start = performance.now();

    for await (const event of generateAssistantResponse({
      conversationId: context.conversationId,
      userId: context.userId,
      message: turn.question,
      history,
      evaluation: { parameters, sources, onToolCall: (call) => tools.push({ name: call.name, input: call.input }) },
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
      text: excerpt.text.slice(0, STORED_EXCERPT_CHARS),
    }));
    const first = Math.min(firstPass ?? 0, excerpts.length);
    results.push({
      turn,
      answer,
      excerpts,
      firstPass: first,
      tools,
      durationMs: Math.round(performance.now() - start),
      measures: measureTurn({ turn, answer, excerpts, firstPass: first, tools }),
    });
    history.push(message(MessageRole.ASSISTANT, answer));
  }

  return results;
}

/**
 * Runs an evaluation: each question of its scope answered through the chat's path with the run's pipeline, in a
 * conversation of the set's project (its documents only), measured, then judged by Claude Opus. A question that fails
 * is kept with its error; the run stops after MAX_FAILURES_IN_A_ROW, or when an admin stops it.
 */
export async function runEvalRun(runId: string): Promise<void> {
  const run = await prisma.evalRun.findUnique({ where: { id: runId }, include: { set: true } });
  if (!run || (run.status !== JobStatus.QUEUED && run.status !== JobStatus.RUNNING)) return;

  // Left by a run the worker stopped mid-way.
  await prisma.conversation.deleteMany({ where: { projectId: run.set.projectId, title: CONVERSATION_TITLE, messages: { none: {} } } });
  let conversationId: string | null = null;

  try {
    // A job run again after the worker stopped mid-way (BullMQ stalled job) starts over.
    await prisma.evalResult.deleteMany({ where: { runId } });
    const validated = await prisma.evalQuestion.findMany({ where: { setId: run.setId, status: EvalQuestionStatus.VALIDATED } });
    const questions = selectQuestions(validated, run.scope);
    if (questions.length === 0) throw new Error("Aucune question validée dans cette sélection.");

    await prisma.evalRun.update({ where: { id: runId }, data: { status: JobStatus.RUNNING, progress: 0, total: questions.length } });
    const judge = await getJudgeClient();
    conversationId = (await prisma.conversation.create({
      data: { userId: run.set.userId, projectId: run.set.projectId, title: CONVERSATION_TITLE },
    })).id;
    const context = { conversationId, userId: run.set.userId, parameters: run.parameters };

    const documentIds = [...new Set(questions.flatMap((question) => EvalTurnsSchema.parse(question.turns).flatMap((turn) => turn.documentIds)))];
    const documentNames = Object.fromEntries((await prisma.document.findMany({
      where: { id: { in: documentIds } },
      select: { id: true, displayName: true },
    })).map((document) => [document.id, document.displayName]));

    let failuresInARow = 0;
    let stopped = false;

    await mapWithConcurrency(questions, CONCURRENCY, async (question) => {
      if (stopped) return;
      const { status } = await prisma.evalRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true } });
      if (status === JobStatus.CANCELLED) {
        stopped = true;
        return;
      }

      let turns: ResultTurn[] | null = null;
      let error: string | null = null;
      try {
        const answered = await answerTurns(EvalTurnsSchema.parse(question.turns), context);
        const marks = await judgeTurns(judge, question.category, answered.map((turn) => ({ ...turn, judge: null })), documentNames);
        turns = answered.map((turn, index) => ({ ...turn, judge: marks[index]! }));
        failuresInARow = 0;
      } catch (failure) {
        console.error(`Evaluation ${runId}, question ${question.id}:`, failure);
        error = userErrorMessage(failure, true);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) throw new Error(`${MAX_FAILURES_IN_A_ROW} questions en échec d'affilée, dernière erreur : ${error}`);
      }

      await prisma.evalResult.create({ data: { runId, questionId: question.id, turns: (turns ?? []) as Prisma.InputJsonValue, error } });
      await prisma.evalRun.update({ where: { id: runId }, data: { progress: { increment: 1 } } });
    });

    const results = await prisma.evalResult.findMany({ where: { runId }, include: { question: { select: { category: true } } } });
    const summary = summarize(results.map((result) => ({ category: result.question.category, turns: result.error ? null : result.turns as ResultTurn[] })));
    await prisma.evalRun.update({
      where: { id: runId },
      data: { status: stopped ? JobStatus.CANCELLED : JobStatus.COMPLETED, finishedAt: new Date(), summary: summary as Prisma.InputJsonValue },
    });
  } catch (error) {
    console.error(`Evaluation ${runId} failed:`, error);
    await prisma.evalRun.update({ where: { id: runId }, data: { status: JobStatus.FAILED, finishedAt: new Date(), errorMessage: userErrorMessage(error, true) } });
  } finally {
    if (conversationId) await prisma.conversation.delete({ where: { id: conversationId } }).catch(() => {});
  }
}
