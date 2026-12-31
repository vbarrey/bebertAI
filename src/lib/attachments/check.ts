import { getConversationModels } from "@/lib/ai/chat/engine";
import { modelHasCapability } from "@/lib/ai/chat/model-capabilities";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { ATTACHMENT_ERRORS, MAX_ATTACHMENTS_TOTAL, MAX_ATTACHMENT_SIZE, cleanName, prepareAttachment, type PreparedAttachment } from "./prepare";

export type AttachmentError = { fichier: string; erreur: string };

/**
 * The files of a message checked (content, size) and prepared, and readable by the model answering the conversation:
 * VISION for the images, DOCUMENTS for the others, together under MAX_ATTACHMENTS_TOTAL. All of them, or why each
 * refused one is (`errors`), or why all of them are (`error`).
 */
export async function checkAttachments(conversationId: string, uploads: File[]): Promise<{ files: PreparedAttachment[] } | { error?: string; errors: AttachmentError[] }> {
  const { generationModel } = await getConversationModels(conversationId, (await getPipelineConfig()).parameters);
  const accepts = {
    IMAGE: await modelHasCapability(generationModel, "VISION"),
    DOCUMENT: await modelHasCapability(generationModel, "DOCUMENTS"),
  };

  const files: PreparedAttachment[] = [];
  const errors: AttachmentError[] = [];

  for (const upload of uploads) {
    const fichier = cleanName(upload.name);
    // Refused before it is read.
    const prepared = upload.size > MAX_ATTACHMENT_SIZE
      ? { error: ATTACHMENT_ERRORS.size }
      : await prepareAttachment(upload.name, Buffer.from(await upload.arrayBuffer()));

    if ("error" in prepared) errors.push({ fichier, erreur: prepared.error });
    else if (!accepts[prepared.kind]) errors.push({ fichier, erreur: prepared.kind === "IMAGE" ? ATTACHMENT_ERRORS.images : ATTACHMENT_ERRORS.documents });
    else files.push(prepared);
  }

  if (errors.length > 0) return { errors };
  if (files.reduce((total, file) => total + file.data.length, 0) > MAX_ATTACHMENTS_TOTAL) return { error: ATTACHMENT_ERRORS.total, errors };
  return { files };
}
