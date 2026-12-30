import type { Metadata } from "next";

import { IndexingAdmin } from "@/components/admin/indexing/IndexingAdmin";
import { getIndexingOverview } from "@/lib/queries/admin-indexing";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Indexation" };

export default async function IndexingAdminPage() {
  await requireAdmin();

  return <IndexingAdmin overview={await getIndexingOverview()} />;
}
