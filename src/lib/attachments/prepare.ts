import JSZip from "jszip";
import mammoth from "mammoth";
import sharp from "sharp";
import { getDocumentProxy } from "unpdf";

// docs/chat-attachments.md
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024;
// The files and the multipart overhead.
export const MAX_ATTACHMENTS_REQUEST = MAX_ATTACHMENTS * MAX_ATTACHMENT_SIZE + 1024 * 1024;
// The files of one message once prepared: base64 makes them 4/3 larger, under Anthropic's 32 MB per request.
export const MAX_ATTACHMENTS_TOTAL = 22 * 1024 * 1024;
// Decoded in the web process: a 10 MB PNG of one colour can hold 16 000 × 16 000 px, about 1 GB once decoded.
// Phone photos (12 to 50 Mpx) pass.
const MAX_IMAGE_PIXELS = 50_000_000;
// What a DOCX may hold once really unzipped: mammoth unzips it in memory.
export const MAX_DOCX_UNZIPPED = 50 * 1024 * 1024;
// Claude reads at most 1568 px on the long side (as src/lib/rag/indexing/vision.ts).
const MAX_SIDE = 1568;
const MAX_NAME_LENGTH = 200;

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const ATTACHMENT_ERRORS = {
  format: "Format non pris en charge (PNG, JPEG, WebP, GIF, PDF, DOCX, TXT).",
  size: "Fichier trop volumineux (plus de 10 Mo).",
  empty: "Fichier vide.",
  unreadable: "Fichier illisible.",
  images: "Le modèle de la conversation ne lit pas les images.",
  documents: "Le modèle de la conversation ne lit pas les documents.",
  pixels: "Image trop grande (plus de 50 millions de pixels).",
  unzipped: "Document trop volumineux une fois décompressé (plus de 50 Mo).",
  total: "Les fichiers dépassent 22 Mo au total une fois préparés : envoyez-les en plusieurs messages.",
} as const;

/** A file checked and ready to be stored: images reduced and reencoded. */
export type PreparedAttachment = {
  kind: "IMAGE" | "DOCUMENT";
  mime: string;
  name: string;
  data: Buffer;
  width: number | null;
  height: number | null;
  pages: number | null;
};

type Detected = "png" | "jpeg" | "webp" | "gif" | "pdf" | "zip" | "txt";

const startsWith = (data: Buffer, bytes: number[], offset = 0) => bytes.every((byte, index) => data[offset + index] === byte);

/** The real type of the file from its first bytes; text: valid UTF-8 without NUL. */
export function detectType(data: Buffer): Detected | null {
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(data, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(data, [0x52, 0x49, 0x46, 0x46]) && startsWith(data, [0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  if (startsWith(data, [0x47, 0x49, 0x46, 0x38])) return "gif";
  if (startsWith(data, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";
  if (startsWith(data, [0x50, 0x4b, 0x03, 0x04])) return "zip";
  if (data.includes(0)) return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return "txt";
  } catch {
    return null;
  }
}

/** Shown only: no path, no control character. */
export function cleanName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return base.slice(0, MAX_NAME_LENGTH) || "fichier";
}

/**
 * Whether the ZIP unzips to more than `limit` bytes, counted as it is really unzipped (the sizes it declares can lie)
 * and stopped there.
 */
type ZipStream = {
  on(event: "data", listener: (chunk: Uint8Array) => void): ZipStream;
  on(event: "error", listener: (error: Error) => void): ZipStream;
  on(event: "end", listener: () => void): ZipStream;
  pause(): ZipStream;
  resume(): ZipStream;
};

async function unzipsOver(data: Buffer, limit: number): Promise<boolean> {
  const zip = await JSZip.loadAsync(data);
  let total = 0;
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue;
    const over = await new Promise<boolean>((resolve, reject) => {
      // Documented by JSZip, missing from its typings.
      const stream = (file as unknown as { internalStream(type: "uint8array"): ZipStream }).internalStream("uint8array");
      stream
        .on("data", (chunk: Uint8Array) => {
          total += chunk.length;
          if (total > limit) {
            stream.pause();
            resolve(true);
          }
        })
        .on("error", reject)
        .on("end", () => resolve(false))
        .resume();
    });
    if (over) return true;
  }
  return false;
}

/**
 * Checks the file and gets it ready, or says why it is refused (ATTACHMENT_ERRORS). The type comes from the content
 * only. The model capabilities are checked by the caller, from `kind`.
 */
export async function prepareAttachment(name: string, data: Buffer): Promise<PreparedAttachment | { error: string }> {
  if (data.length === 0) return { error: ATTACHMENT_ERRORS.empty };
  if (data.length > MAX_ATTACHMENT_SIZE) return { error: ATTACHMENT_ERRORS.size };

  const type = detectType(data);
  if (!type) return { error: ATTACHMENT_ERRORS.format };
  const base = { name: cleanName(name), width: null, height: null, pages: null };

  try {
    switch (type) {
      case "pdf": {
        const pdf = await getDocumentProxy(new Uint8Array(data));
        return { ...base, kind: "DOCUMENT", mime: "application/pdf", data, pages: pdf.numPages };
      }
      case "zip": {
        if (await unzipsOver(data, MAX_DOCX_UNZIPPED)) return { error: ATTACHMENT_ERRORS.unzipped };
        // A ZIP that is no Word document has no word/document.xml: mammoth throws.
        await mammoth.extractRawText({ buffer: data });
        return { ...base, kind: "DOCUMENT", mime: DOCX_MIME, data };
      }
      case "txt":
        return { ...base, kind: "DOCUMENT", mime: "text/plain", data };
      default: {
        const { width = 0, height = 0 } = await sharp(data).metadata();
        if (width * height > MAX_IMAGE_PIXELS) return { error: ATTACHMENT_ERRORS.pixels };
        // Upright from its EXIF orientation; the first frame of a GIF.
        const image = sharp(data, { limitInputPixels: MAX_IMAGE_PIXELS }).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true });
        const jpeg = type === "jpeg";
        const { data: out, info } = await (jpeg ? image.jpeg({ quality: 85 }) : image.png()).toBuffer({ resolveWithObject: true });
        return { ...base, kind: "IMAGE", mime: jpeg ? "image/jpeg" : "image/png", data: out, width: info.width, height: info.height };
      }
    }
  } catch {
    return { error: ATTACHMENT_ERRORS.unreadable };
  }
}
