import type { Metadata } from "next";

import { EvaluationAdmin } from "@/components/admin/evaluation/EvaluationAdmin";
import { listEvalSets, listEvalSources } from "@/lib/queries/admin-evaluation";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Évaluation" };

export default async function EvaluationAdminPage() {
  await requireAdmin();

  const [sets, sources] = await Promise.all([listEvalSets(), listEvalSources()]);

  return <EvaluationAdmin sets={sets} sources={sources} />;
}
