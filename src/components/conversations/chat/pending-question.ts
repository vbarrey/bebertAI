import type { AttachmentDestination } from "@/lib/chat/attachments";

import type { PendingFile } from "./ChatAttachments";

// The question asked from the home page, with its files, handed to the chat of the conversation it opened: kept in
// memory across the client-side navigation, not in the URL (no length limit, not asked again on a reload).
export type PendingQuestion = { question: string; files: PendingFile[]; destination: AttachmentDestination };

const pending = new Map<string, PendingQuestion>();

export function setPendingQuestion(conversationId: string, question: PendingQuestion) {
  pending.set(conversationId, question);
}

/** The question once: a second call, as when an effect runs twice in development, gets nothing. */
export function takePendingQuestion(conversationId: string): PendingQuestion | undefined {
  const question = pending.get(conversationId);
  pending.delete(conversationId);
  return question;
}
