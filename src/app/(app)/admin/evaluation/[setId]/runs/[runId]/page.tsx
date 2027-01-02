import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { EvalRunDetail } from "@/components/admin/evaluation/EvalRunDetail";
import { getEvalRun } from "@/lib/queries/admin-evaluation";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Évaluation" };

export default async function EvalRunPage({ params }: { params: Promise<{ setId: string; runId: string }> }) {
  await requireAdmin();

  const { setId, runId } = await params;
  const run = await getEvalRun(runId);
  if (!run || run.setId !== setId) notFound();

  return <EvalRunDetail run={run} />;
}
