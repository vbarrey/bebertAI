import type { Metadata } from "next";

import { IndexingAdmin } from "@/components/admin/indexing/IndexingAdmin";
import { currentChunking, getIndexingOverview } from "@/lib/queries/admin-indexing";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Indexation" };

export default async function IndexingAdminPage() {
  await requireAdmin();

  return <IndexingAdmin overview={await getIndexingOverview(currentChunking((await getPipelineConfig()).parameters))} />;
}
