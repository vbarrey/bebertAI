import "server-only";

import type { EvalCategory, EvalQuestionStatus } from "@prisma/client";

import { EvalTurnsSchema, type EvalTurn } from "@/lib/evaluation/types";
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
    },
  });
  if (!set) return null;

  const questions: EvalQuestionView[] = set.questions.map((question) => ({ ...question, turns: EvalTurnsSchema.parse(question.turns) }));
  const ids = [...new Set(questions.flatMap((question) => question.turns.flatMap((turn) => turn.documentIds)))];
  const documents = await prisma.document.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, sourcePath: true } });

  return {
    ...set,
    questions,
    documents: Object.fromEntries(documents.map((document) => [document.id, { name: document.displayName, folder: document.sourcePath?.split("/").at(-1) ?? "" }])),
  };
}

export type EvalSetDetail = NonNullable<Awaited<ReturnType<typeof getEvalSet>>>;
