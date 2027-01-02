import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { EvalSetReview } from "@/components/admin/evaluation/EvalSetReview";
import { getEvalSet } from "@/lib/queries/admin-evaluation";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Évaluation" };

export default async function EvalSetPage({ params }: { params: Promise<{ setId: string }> }) {
  const admin = await requireAdmin();

  const set = await getEvalSet((await params).setId);
  if (!set) notFound();

  return <EvalSetReview set={set} showPages={set.userId === admin.id} />;
}
