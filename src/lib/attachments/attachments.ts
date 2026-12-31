import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import mammoth from "mammoth";
import { extractText } from "unpdf";
import type { AttachmentDestination, MessageAttachment, Prisma } from "@prisma/client";

import type { Message, MessageFile } from "@/lib/ai/types";
import type { ChatAttachment } from "@/types/chat";
import type { DocumentFormat } from "@/lib/documents/format";
import { importDocuments } from "@/lib/documents/import";
import { deleteDocumentFile, getDocumentFilePath, storeDocumentFile } from "@/lib/documents/storage";
import { prisma } from "@/lib/prisma";
import { framedFile } from "@/lib/rag/context";
import { DOCX_MIME, type PreparedAttachment } from "./prepare";

export const DESTINATIONS = ["conversation", "project", "library"] as const;
export type Destination = (typeof DESTINATIONS)[number];

// Text of a DOCX, TXT or PDF given with its message (the tool gives less: TOOL_RESULT_MAX_CHARS).
export const ATTACHMENT_TEXT_MAX_CHARS = 60_000;

const FORMATS: Record<string, DocumentFormat> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "application/pdf": "PDF",
  [DOCX_MIME]: "DOCX",
  "text/plain": "TXT",
};

export function toChatAttachment(attachment: MessageAttachment): ChatAttachment {
  const { id, mime, name, size, width, height, pages, documentId } = attachment;
  return {
    id, mime, name, size, width, height, pages, documentId,
    kind: attachment.kind === "IMAGE" ? "image" : "document",
    destination: attachment.destination.toLowerCase() as Destination,
    url: `/api/attachments/${id}`,
  };
}

export type ImportDocuments = typeof importDocuments;

/**
 * A copy of the file as a document of the user, in the project or the library, queued for indexing like an import.
 * A document with the same content already there is the one returned (and joins the project selection).
 */
async function createDocument(userId: string, file: PreparedAttachment, projectId: string | null, importDocs: ImportDocuments): Promise<string | null> {
  const id = randomUUID();
  const checksum = createHash("sha256").update(file.data).digest("hex");
  await storeDocumentFile(id, file.data);
  await importDocs(userId, [{
    id, storagePath: id, displayName: file.name, format: FORMATS[file.mime]!, checksum, fileSize: file.data.length,
    sourceType: "LOCAL", sourceRef: null,
  }], new Map(), true, projectId);

  return (await prisma.document.findUnique({ where: { userId_checksum: { userId, checksum } }, select: { id: true } }))?.id ?? null;
}

/**
 * Stores the files of a user message, named by the server. The project and library destinations also create a
 * document; its failure leaves the attachment without one (documentId null).
 */
export async function saveAttachments(
  { messageId, userId, files, destination, projectId }: {
    messageId: string;
    userId: string;
    files: PreparedAttachment[];
    destination: Destination;
    // The conversation's: checked by the route for the project destination.
    projectId: string | null;
  },
  importDocs: ImportDocuments = importDocuments,
): Promise<ChatAttachment[]> {
  const saved: ChatAttachment[] = [];

  for (const file of files) {
    const id = `att_${randomUUID().replaceAll("-", "")}`;
    await storeDocumentFile(id, file.data);

    let documentId: string | null = null;
    if (destination !== "conversation") {
      try {
        documentId = await createDocument(userId, file, destination === "project" ? projectId : null, importDocs);
      } catch (error) {
        console.error(`[attachments] no document for ${id}:`, error instanceof Error ? error.message : error);
      }
    }

    const attachment = await prisma.messageAttachment.create({
      data: {
        id, messageId, userId, kind: file.kind, mime: file.mime, name: file.name, size: file.data.length,
        width: file.width, height: file.height, pages: file.pages, storagePath: id,
        destination: destination.toUpperCase() as AttachmentDestination, documentId,
      },
    }).catch(async (error) => {
      await deleteDocumentFile(id);
      throw error;
    });
    saved.push(toChatAttachment(attachment));
  }

  return saved;
}

/**
 * Deletes what `where` matches, then the files of the attachments it took along (cascade): a message, a conversation.
 */
export async function deleteWithAttachmentFiles(where: Prisma.MessageAttachmentWhereInput, remove: () => Promise<unknown>): Promise<void> {
  const files = await prisma.messageAttachment.findMany({ where, select: { storagePath: true } });
  await remove();
  await Promise.allSettled(files.map(({ storagePath }) => deleteDocumentFile(storagePath)));
}

type AttachmentInfo = Pick<MessageAttachment, "id" | "kind" | "mime" | "name" | "width" | "height" | "pages">;

/** What the model keeps of a file after its message: `voir_fichier` shows it again. */
export function attachmentTrace(attachment: AttachmentInfo): string {
  const { kind, mime, width, height, pages } = attachment;
  const what = kind === "IMAGE"
    ? `image ${width}×${height}`
    : mime === "application/pdf"
      ? `document PDF, ${pages} page${pages === 1 ? "" : "s"}`
      : mime === DOCX_MIME ? "document DOCX" : "document texte";
  return `[Fichier joint : ${attachment.name.replace(/[[\]]/g, "")}, id ${attachment.id}, ${what}]`;
}

const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}\n[… suite non affichée]` : text;

/** The file for the model: an image or a PDF as a file, a DOCX or a TXT as framed text. */
async function forModel(attachment: AttachmentInfo & Pick<MessageAttachment, "storagePath">, maxChars: number): Promise<{ text: string; file?: MessageFile }> {
  const data = await readFile(getDocumentFilePath(attachment.storagePath));

  if (attachment.kind === "IMAGE") {
    return { text: "", file: { type: "image", mimeType: attachment.mime as "image/png" | "image/jpeg", data: data.toString("base64") } };
  }
  if (attachment.mime === "application/pdf") {
    const { text } = await extractText(new Uint8Array(data), { mergePages: true });
    return { text: "", file: { type: "pdf", name: attachment.name, data: data.toString("base64"), text: cut(text, maxChars), pages: attachment.pages ?? 1 } };
  }

  const text = attachment.mime === DOCX_MIME ? (await mammoth.extractRawText({ buffer: data })).value : data.toString("utf8");
  return { text: framedFile(attachment.name, cut(text, maxChars)) };
}

/**
 * A history message for the model: the question being answered (`current`) with its files, an earlier one with the
 * trace of its files only.
 */
export async function withAttachments(message: Message, attachments: MessageAttachment[], current: boolean): Promise<Message> {
  if (attachments.length === 0) return message;

  const traces = attachments.map(attachmentTrace);
  if (!current) return { ...message, content: [message.content, ...traces].join("\n") };

  const parts = await Promise.all(attachments.map((attachment) => forModel(attachment, ATTACHMENT_TEXT_MAX_CHARS)));
  const files = parts.flatMap(({ file }) => (file ? [file] : []));
  return {
    ...message,
    content: [message.content, ...traces, ...parts.map(({ text }) => text)].filter(Boolean).join("\n\n"),
    ...(files.length > 0 ? { files } : {}),
  };
}

/**
 * voir_fichier: a file of this conversation's messages, of its owner only. A PDF goes as a file to a model reading
 * documents, as text to the others.
 */
export async function viewAttachment(
  id: string,
  { conversationId, userId, accepts }: { conversationId: string; userId: string; accepts: { images: boolean; documents: boolean } },
  maxChars: number,
): Promise<{ content: string; isError?: boolean; files?: MessageFile[]; label?: string }> {
  const attachment = await prisma.messageAttachment.findFirst({
    where: { id, userId, message: { conversationId, conversation: { userId } } },
  });
  if (!attachment) return { content: "Fichier introuvable dans cette conversation.", isError: true };
  if (attachment.kind === "IMAGE" && !accepts.images) return { content: "Ce modèle ne lit pas les images.", isError: true };

  const label = `A regardé ${attachment.name}`;
  const { text, file } = await forModel(attachment, maxChars);
  if (file?.type === "pdf" && !accepts.documents) return { content: framedFile(attachment.name, file.text), label };

  return { content: text || attachmentTrace(attachment), ...(file ? { files: [file] } : {}), label };
}
