import type { DocumentScope, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

type ConversationScope = { userId: string; project: { id: string; documentScope: DocumentScope } | null };

/** The documents searched in the owner's collection: only those listed, or all but those listed. */
export type DocumentFilter = { only: string[] } | { except: string[] };

/**
 * The documents a conversation searches, always among its owner's:
 * - outside any project, the library (the documents imported for a project are left out);
 * - in a project, its own documents, and the whole library or the documents it selected in it.
 */
export function documentScopeWhere({ userId, project }: ConversationScope): Prisma.DocumentWhereInput {
  if (!project) return { userId, ownerProjectId: null };

  return {
    userId,
    ...(project.documentScope === "ALL"
      ? { OR: [{ ownerProjectId: null }, { ownerProjectId: project.id }] }
      : { OR: [{ ownerProjectId: project.id }, { projects: { some: { projectId: project.id } } }] }),
  };
}

/** The owner of the conversation and its project with its scope (null outside any project); null when unknown. */
export async function getConversationScope(conversationId: string): Promise<ConversationScope | null> {
  return prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { userId: true, project: { select: { id: true, documentScope: true } } },
  });
}

/**
 * The user's documents matching `where`, as the shorter of their list and the list of the user's other documents:
 * the collection holds the user's chunks only, so leaving the others out is the same search. The Qdrant filter, sent
 * with every prefetch, stays a few ids for the library or a project, however many documents the user has.
 */
export async function documentFilter(userId: string, where: Prisma.DocumentWhereInput): Promise<DocumentFilter> {
  const [all, matching] = await Promise.all([
    prisma.document.findMany({ where: { userId }, select: { id: true } }),
    prisma.document.findMany({ where: { AND: [{ userId }, where] }, select: { id: true } }),
  ]);
  const only = new Set(matching.map((document) => document.id));

  return only.size <= all.length / 2
    ? { only: [...only] }
    : { except: all.map((document) => document.id).filter((id) => !only.has(id)) };
}

/** The documents the conversation may search; none for an unknown conversation. */
export async function getSearchableDocuments(conversationId: string): Promise<DocumentFilter> {
  const scope = await getConversationScope(conversationId);

  return scope ? documentFilter(scope.userId, documentScopeWhere(scope)) : { only: [] };
}
