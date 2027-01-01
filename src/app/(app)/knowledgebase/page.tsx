import type { Metadata } from "next";

import { KnowledgeBase } from "@/components/knowledge/KnowledgeBase";
import { listKnowledgeSources } from "@/lib/queries/knowledge-source";
import { getProjects } from "@/lib/queries/project";
import { requireUser } from "@/lib/session";

type Props = {
  // Set by the Google Drive OAuth callback: connected or error.
  searchParams: Promise<{ googleDrive?: string }>;
};

export const metadata: Metadata = { title: "Base de connaissance" };

export default async function KnowledgeBasePage({ searchParams }: Props) {
  const user = await requireUser();
  const [data, projects, { googleDrive }] = await Promise.all([listKnowledgeSources(user.id), getProjects(user.id), searchParams]);

  return <KnowledgeBase data={data} projects={projects.map(({ id, name }) => ({ id, name }))} googleDriveResult={googleDrive} />;
}
