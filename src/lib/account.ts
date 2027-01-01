import "server-only";

import { rm } from "node:fs/promises";

import { deleteDocumentFile } from "@/lib/documents/storage";
import { disconnectGoogleDrive } from "@/lib/google-drive/auth";
import { prisma } from "@/lib/prisma";
import { deleteChunksCollection } from "@/lib/qdrant/collections";

/** Refused when the account is the last admin able to sign in: nobody could manage the instance any more. */
export async function isLastAdmin(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (user?.role !== "admin") return false;

  const otherAdmins = await prisma.user.count({ where: { id: { not: userId }, role: "admin", OR: [{ banned: false }, { banned: null }] } });
  return otherAdmins === 0;
}

/**
 * Erases everything the user owns: Google Drive access (revoked at Google), conversations and their attachments,
 * documents with their files and vectors, knowledge sources, projects and exports. Sessions, login accounts and
 * export jobs go with the user row (cascade), deleted by Better Auth right after.
 */
export async function deleteUserData(userId: string): Promise<void> {
  await disconnectGoogleDrive(userId);

  const [documents, attachments, exports] = await Promise.all([
    prisma.document.findMany({ where: { userId }, select: { storagePath: true } }),
    prisma.messageAttachment.findMany({ where: { userId }, select: { storagePath: true } }),
    prisma.bundleJob.findMany({ where: { userId, filePath: { not: null } }, select: { filePath: true } }),
  ]);

  // Children first: these relations to the user are Restrict. Chunks, indexing jobs, messages follow by cascade.
  await prisma.$transaction([
    prisma.conversation.deleteMany({ where: { userId } }),
    prisma.messageAttachment.deleteMany({ where: { userId } }),
    prisma.document.deleteMany({ where: { userId } }),
    prisma.knowledgeSource.deleteMany({ where: { userId } }),
    prisma.project.deleteMany({ where: { userId } }),
  ]);

  // The rows are gone: a file or a collection left behind is unreachable, so failures are logged, not fatal.
  const results = await Promise.allSettled([
    ...[...documents, ...attachments].map(({ storagePath }) => deleteDocumentFile(storagePath)),
    ...exports.map(({ filePath }) => rm(filePath!, { force: true })),
    deleteChunksCollection(userId),
  ]);

  for (const result of results) {
    if (result.status === "rejected") console.error(`Account ${userId} deletion left data behind:`, result.reason);
  }
}
