import { MessageRole, MessageStatus } from "@prisma/client";
import type { ChatStep } from "@/lib/ai/chat/steps";
import type { ChatSource } from "@/lib/ai/types";
import type { AttachmentDestination, AttachmentKind } from "@/lib/chat/attachments";

// A file joined to a question, as the server stores it (docs/chat-attachments.md).
export type ChatAttachment = {
    id: string;
    kind: AttachmentKind;
    mime: string;
    name: string;
    size: number;
    width: number | null;
    height: number | null;
    pages: number | null;
    destination: AttachmentDestination;
    documentId: string | null;
    url: string;
};

export type ChatMessage = {
    id: string;
    role: MessageRole;
    status: MessageStatus;
    content: string;
    createdAt: Date;
    // Progress of an answer being generated, never saved.
    step?: ChatStep;
    // Documents the answer was generated from.
    sources?: ChatSource[];
    // Files joined to a user message.
    attachments?: ChatAttachment[];
    // Why the answer failed, told by the stream; never saved.
    error?: string;
};
