import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { EvalCompare } from "@/components/admin/evaluation/EvalCompare";
import { compareRuns, type RunResult } from "@/lib/evaluation/compare";
import { getEvalRun, type EvalRunDetail } from "@/lib/queries/admin-evaluation";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Évaluation" };

const resultsOf = (run: EvalRunDetail): RunResult[] => run.results.map((result) => ({
  questionId: result.question.id,
  position: result.question.position,
  category: result.question.category,
  holdout: result.question.holdout,
  turns: result.error ? null : result.turns,
}));

export default async function EvalComparePage({ params, searchParams }: {
  params: Promise<{ setId: string }>;
  searchParams: Promise<{ a?: string; b?: string }>;
}) {
  await requireAdmin();

  const { setId } = await params;
  const { a: idA, b: idB } = await searchParams;
  const [a, b] = await Promise.all([idA ? getEvalRun(idA) : null, idB ? getEvalRun(idB) : null]);
  if (!a || !b || a.setId !== setId || b.setId !== setId) notFound();

  return <EvalCompare a={a} b={b} {...compareRuns(resultsOf(a), resultsOf(b))} />;
}
