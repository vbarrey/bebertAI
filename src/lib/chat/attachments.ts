// Shared by the chat input and its tests: keep it free of server imports.

export const MAX_ATTACHMENTS = 5;
// Same limits as the server (docs/chat-attachments.md), which checks them again.
export const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024;

export type AttachmentKind = "image" | "document";
export type AttachmentDestination = "conversation" | "project" | "library";

const FORMATS: Record<string, { mimeType: string; kind: AttachmentKind }> = {
  ".png": { mimeType: "image/png", kind: "image" },
  ".jpg": { mimeType: "image/jpeg", kind: "image" },
  ".jpeg": { mimeType: "image/jpeg", kind: "image" },
  ".webp": { mimeType: "image/webp", kind: "image" },
  ".gif": { mimeType: "image/gif", kind: "image" },
  ".pdf": { mimeType: "application/pdf", kind: "document" },
  ".docx": { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "document" },
  ".txt": { mimeType: "text/plain", kind: "document" },
};

// The file inputs' accept: the extensions and their types, some systems know only one of them.
const accept = (kinds: AttachmentKind[]) => [...new Set(Object.entries(FORMATS)
  .filter(([, format]) => kinds.includes(format.kind))
  .flatMap(([extension, { mimeType }]) => [extension, mimeType]))].join(",");
export const ATTACHMENT_ACCEPT = accept(["image", "document"]);
export const IMAGE_ACCEPT = accept(["image"]);

export function attachmentKind(file: { name: string; type: string }): AttachmentKind | null {
  const byType = Object.values(FORMATS).find((format) => format.mimeType === file.type);
  if (byType) return byType.kind;
  const dot = file.name.lastIndexOf(".");
  return dot < 0 ? null : FORMATS[file.name.slice(dot).toLowerCase()]?.kind ?? null;
}

/**
 * The error of each file added after `alreadyAttached` others, null when it can be sent: format, size, then the
 * number of files, the refused ones not counted.
 */
export function attachmentErrors(files: { name: string; type: string; size: number }[], alreadyAttached: number): (string | null)[] {
  let count = alreadyAttached;
  return files.map((file) => {
    if (!attachmentKind(file)) return `${file.name} : format non pris en charge. Utilisez PNG, JPEG, WebP, GIF, PDF, Word ou texte.`;
    if (file.size > MAX_ATTACHMENT_SIZE) return `${file.name} : fichier trop volumineux (plus de ${MAX_ATTACHMENT_SIZE / 1024 / 1024} Mo).`;
    if (count >= MAX_ATTACHMENTS) return `${file.name} : ${MAX_ATTACHMENTS} fichiers au plus par message.`;
    count++;
    return null;
  });
}

export const DESTINATION_LABELS: Record<AttachmentDestination, string> = {
  conversation: "Cette conversation",
  project: "Ce projet",
  library: "Ma bibliothèque",
};

export function availableDestinations(inProject: boolean): AttachmentDestination[] {
  return inProject ? ["conversation", "project", "library"] : ["conversation", "library"];
}

export type AttachmentCapabilities = { acceptsImages: boolean; acceptsDocuments: boolean };

const accepts = (model: AttachmentCapabilities, kind: AttachmentKind) =>
  kind === "image" ? model.acceptsImages : model.acceptsDocuments;

/** What the model cannot read among the attached kinds, e.g. « ne lit pas les images »; null when it reads them all. */
export function unreadableAttachments(model: AttachmentCapabilities, kinds: AttachmentKind[]): string | null {
  const images = kinds.includes("image") && !model.acceptsImages;
  const documents = kinds.includes("document") && !model.acceptsDocuments;
  if (images && documents) return "ne lit ni les images ni les documents";
  if (images) return "ne lit pas les images";
  if (documents) return "ne lit pas les documents";
  return null;
}

/** The first model, in the selector's order, that reads every attached kind. */
export function firstCompatibleModel<M extends AttachmentCapabilities>(
  providers: { id: string; models: M[] }[],
  kinds: AttachmentKind[],
): { providerId: string; model: M } | null {
  for (const provider of providers) {
    const model = provider.models.find((model) => kinds.every((kind) => accepts(model, kind)));
    if (model) return { providerId: provider.id, model };
  }
  return null;
}
