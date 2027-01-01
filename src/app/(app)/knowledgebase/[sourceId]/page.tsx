import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { SourceDetail } from "@/components/knowledge/SourceDetail";
import { getComputedSourceCounts, getKnowledgeSource } from "@/lib/queries/knowledge-source";
import { getProjects } from "@/lib/queries/project";
import { requireUser } from "@/lib/session";

type Props = { params: Promise<{ sourceId: string }> };

// The computed sources, by their address; any other is a synced Drive folder's id.
const COMPUTED = { manuels: "manual", conversations: "conversations" } as const;

export const metadata: Metadata = { title: "Base de connaissance" };

export default async function KnowledgeSourcePage({ params }: Props) {
  const user = await requireUser();
  const { sourceId } = await params;
  const projects = (await getProjects(user.id)).map(({ id, name }) => ({ id, name }));
  const kind = Object.hasOwn(COMPUTED, sourceId) ? COMPUTED[sourceId as keyof typeof COMPUTED] : null;

  if (kind) {
    return <SourceDetail kind={kind} counts={await getComputedSourceCounts(user.id, kind)} projects={projects} />;
  }

  const source = await getKnowledgeSource(user.id, sourceId);
  if (!source) notFound();

  return <SourceDetail kind="drive" source={source} projects={projects} />;
}
