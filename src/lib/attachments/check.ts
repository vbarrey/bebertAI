import { getConversationModels } from "@/lib/ai/chat/engine";
import { modelHasCapability } from "@/lib/ai/chat/model-capabilities";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { ATTACHMENT_ERRORS, MAX_ATTACHMENT_SIZE, cleanName, prepareAttachment, type PreparedAttachment } from "./prepare";

export type AttachmentError = { fichier: string; erreur: string };

/**
 * The files of a message checked (content, size) and prepared, and readable by the model answering the conversation:
 * VISION for the images, DOCUMENTS for the others. All of them, or why each refused one is.
 */
export async function checkAttachments(conversationId: string, uploads: File[]): Promise<{ files: PreparedAttachment[] } | { errors: AttachmentError[] }> {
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

  return errors.length > 0 ? { errors } : { files };
}
