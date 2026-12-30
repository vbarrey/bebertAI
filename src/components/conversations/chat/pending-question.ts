// The question asked from the home page, handed to the chat of the conversation it opened: kept in memory across the
// client-side navigation, not in the URL (no length limit, not asked again on a reload).
const pending = new Map<string, string>();

export function setPendingQuestion(conversationId: string, question: string) {
  pending.set(conversationId, question);
}

/** The question once: a second call, as when an effect runs twice in development, gets nothing. */
export function takePendingQuestion(conversationId: string): string | undefined {
  const question = pending.get(conversationId);
  pending.delete(conversationId);
  return question;
}
