import "server-only";

import type { EvalCategory, EvalQuestionStatus } from "@prisma/client";

import type { RunSummary } from "@/lib/evaluation/measures";
import type { Proposals } from "@/lib/evaluation/propose";
import { EvalTurnsSchema, type EvalTurn, type ResultTurn } from "@/lib/evaluation/types";
import { prisma } from "@/lib/prisma";

const NO_COUNTS: Record<EvalQuestionStatus, number> = { TO_REVIEW: 0, VALIDATED: 0, DISCARDED: 0 };

/** The sets, newest first, with their questions counted by review status. */
export async function listEvalSets() {
  const [sets, counts] = await Promise.all([
    prisma.evalSet.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true, name: true, sourceName: true, status: true, progress: true, total: true, errorMessage: true, createdAt: true,
        user: { select: { email: true } },
        project: { select: { _count: { select: { documents: true } } } },
      },
    }),
    prisma.evalQuestion.groupBy({ by: ["setId", "status"], _count: true }),
  ]);

  return sets.map(({ project, ...set }) => ({
    ...set,
    documents: project._count.documents,
    questions: counts
      .filter((count) => count.setId === set.id)
      .reduce((total, count) => ({ ...total, [count.status]: count._count }), { ...NO_COUNTS }),
  }));
}

export type EvalSetSummary = Awaited<ReturnType<typeof listEvalSets>>[number];

/** The sources a corpus can be drawn from, with their owner and indexed documents. */
export async function listEvalSources() {
  const sources = await prisma.knowledgeSource.findMany({
    orderBy: { name: "asc" },
    select: { id: true, name: true, user: { select: { email: true } }, _count: { select: { documents: { where: { indexingStatus: "PROCESSED" } } } } },
  });
  return sources.map(({ _count, user, ...source }) => ({ ...source, owner: user.email, documents: _count.documents }));
}

export type EvalQuestionView = {
  id: string;
  position: number;
  category: EvalCategory;
  holdout: boolean;
  status: EvalQuestionStatus;
  turns: EvalTurn[];
};

/** A set with its questions in their order and the names of the documents they expect; null when unknown. */
export async function getEvalSet(setId: string) {
  const set = await prisma.evalSet.findUnique({
    where: { id: setId },
    select: {
      id: true, name: true, sourceName: true, status: true, progress: true, total: true, errorMessage: true, createdAt: true, projectId: true, userId: true,
      user: { select: { email: true } },
      questions: { orderBy: { position: "asc" }, select: { id: true, position: true, category: true, holdout: true, status: true, turns: true } },
      runs: {
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, scope: true, status: true, progress: true, total: true, summary: true, errorMessage: true, createdAt: true, overrides: true, batchId: true },
      },
    },
  });
  if (!set) return null;

  const questions: EvalQuestionView[] = set.questions.map((question) => ({ ...question, turns: EvalTurnsSchema.parse(question.turns) }));
  const ids = [...new Set(questions.flatMap((question) => question.turns.flatMap((turn) => turn.documentIds)))];
  const documents = await prisma.document.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, sourcePath: true } });

  return {
    ...set,
    runs: set.runs.map((run) => ({ ...run, summary: run.summary as RunSummary | null, overrides: JSON.stringify(run.overrides) })),
    questions,
    documents: Object.fromEntries(documents.map((document) => [document.id, { name: document.displayName, folder: document.sourcePath?.split("/").at(-1) ?? "" }])),
  };
}

export type EvalSetDetail = NonNullable<Awaited<ReturnType<typeof getEvalSet>>>;

/** An evaluation with each question's result, the question as it is now, and the names of the expected documents. */
export async function getEvalRun(runId: string) {
  const run = await prisma.evalRun.findUnique({
    where: { id: runId },
    select: {
      id: true, setId: true, name: true, scope: true, status: true, progress: true, total: true, summary: true, errorMessage: true,
      createdAt: true, finishedAt: true, overrides: true, proposals: true, batchId: true,
      set: { select: { name: true, runs: { where: { status: "COMPLETED" }, orderBy: { createdAt: "desc" }, select: { id: true, name: true } } } },
      results: {
        select: { id: true, turns: true, error: true, question: { select: { id: true, position: true, category: true, holdout: true } } },
      },
    },
  });
  if (!run) return null;

  const results = run.results
    .map((result) => ({ ...result, turns: result.turns as ResultTurn[] }))
    .sort((a, b) => a.question.position - b.question.position);
  const ids = [...new Set(results.flatMap((result) => result.turns.flatMap((turn) => turn.turn.documentIds)))];
  const documents = await prisma.document.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } });

  return {
    ...run,
    summary: run.summary as RunSummary | null,
    proposals: run.proposals as Proposals | null,
    overrides: JSON.stringify(run.overrides, null, 2),
    results,
    documents: Object.fromEntries(documents.map((document) => [document.id, document.displayName])),
  };
}

export type EvalRunDetail = NonNullable<Awaited<ReturnType<typeof getEvalRun>>>;
