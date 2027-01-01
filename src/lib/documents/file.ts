import { createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Document } from "@prisma/client";
import sharp from "sharp";

import { env } from "@/lib/env";
import { pageCacheKey, PAGE_CACHE_PATH, renderPdfPage } from "@/lib/documents/pages";
import { getDocumentFilePath } from "@/lib/documents/storage";
import { MAX_FILE_SIZE } from "@/lib/documents/upload-limits";
import { downloadDriveFile, GoogleDriveApiError, isPermanentDriveError } from "@/lib/google-drive/client";

/** Why a document's file cannot be shown: 404 gone or out of reach, 413 too large, 502 Drive did not answer. */
export class DocumentFileError extends Error {
  constructor(readonly status: 404 | 413 | 502, message: string) {
    super(message);
    this.name = "DocumentFileError";
  }
}

export type FileDocument = Pick<Document, "id" | "userId" | "sourceType" | "storagePath" | "sourceRef" | "checksum">;
type Download = typeof downloadDriveFile;

const downloads = new Map<string, Promise<string>>();

/**
 * A local path to the file of a document its owner asked for (the caller checked): the stored copy of a local
 * document; a Drive one downloaded with its owner's connection into the page cache, once per checksum (Drive's
 * SHA-256 of the content), concurrent requests sharing the download.
 */
export async function documentFile(document: FileDocument, download: Download = downloadDriveFile): Promise<string> {
  if (document.sourceType === "LOCAL" && document.storagePath) return getDocumentFilePath(document.storagePath);
  if (document.sourceType !== "GOOGLE_DRIVE" || !document.sourceRef) throw new DocumentFileError(404, "Ce document n'a pas de fichier.");

  const cached = path.join(PAGE_CACHE_PATH, `${pageCacheKey(document.id, document.checksum)}-file`);
  let promise = downloads.get(cached);
  if (!promise) {
    promise = cachedDriveFile(document, cached, download).finally(() => downloads.delete(cached));
    downloads.set(cached, promise);
  }
  return promise;
}

async function cachedDriveFile(document: FileDocument, cached: string, download: Download): Promise<string> {
  const now = new Date();
  // Touched on a hit: the least recently used files go first.
  if (await utimes(cached, now, now).then(() => true, () => false)) return cached;

  await mkdir(PAGE_CACHE_PATH, { recursive: true });
  // In the cache folder: renamed into place on the same disk, never read half written.
  const temporary = `${cached}.${randomUUID()}.tmp`;
  let size = 0;

  try {
    const body = await download(document.userId, document.sourceRef!);
    await pipeline(
      Readable.fromWeb(body as NodeReadableStream<Uint8Array>),
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          size += chunk.length;
          done(size > MAX_FILE_SIZE ? new DocumentFileError(413, "Fichier trop volumineux pour être affiché.") : null, chunk);
        },
      }),
      createWriteStream(temporary),
    );
    await rename(temporary, cached);
  } catch (error) {
    await rm(temporary, { force: true });
    throw driveError(error, document.id);
  }

  void trimPageCache();
  return cached;
}

/** A Drive failure as a DocumentFileError, its message without tokens nor Drive's details. */
function driveError(error: unknown, documentId: string): DocumentFileError {
  if (error instanceof DocumentFileError) return error;
  console.warn(`Drive file of document ${documentId} not downloaded: ${(error as Error).message}`);
  return isPermanentDriveError(error) || (error instanceof GoogleDriveApiError && [401, 403].includes(error.status))
    ? new DocumentFileError(404, "Fichier supprimé ou inaccessible dans Google Drive.")
    : new DocumentFileError(502, "Google Drive ne répond pas.");
}

export type CachedFile = { name: string; size: number; usedAt: number };

/** The files to delete for the cache to hold `limit` bytes: the least recently used first. */
export function filesToEvict(files: CachedFile[], limit: number): string[] {
  let total = files.reduce((sum, file) => sum + file.size, 0);
  const evicted: string[] = [];

  for (const file of files.toSorted((a, b) => a.usedAt - b.usedAt)) {
    if (total <= limit) break;
    evicted.push(file.name);
    total -= file.size;
  }

  return evicted;
}

const TRIM_INTERVAL_MS = 30_000;
let lastTrim = 0;

/**
 * The page cache kept under PAGE_CACHE_MAX_MB, at most every 30 s (a gallery writes many thumbnails at once): past
 * it in between, by the files written since.
 */
export async function trimPageCache(limit = env.PAGE_CACHE_MAX_MB * 1024 * 1024): Promise<void> {
  if (Date.now() - lastTrim < TRIM_INTERVAL_MS) return;
  lastTrim = Date.now();

  const files: CachedFile[] = [];
  for (const entry of await readdir(PAGE_CACHE_PATH, { withFileTypes: true }).catch(() => [])) {
    // Neither the renders' folders nor the downloads being written.
    if (!entry.isFile() || entry.name.endsWith(".tmp")) continue;
    const info = await stat(path.join(PAGE_CACHE_PATH, entry.name)).catch(() => null);
    if (info) files.push({ name: entry.name, size: info.size, usedAt: Math.max(info.atimeMs, info.mtimeMs) });
  }

  // A file open on Windows stays: deleted at a later trim.
  await Promise.all(filesToEvict(files, limit).map((name) => rm(path.join(PAGE_CACHE_PATH, name), { force: true }).catch(() => undefined)));
}

export const THUMBNAIL_SIZES = [256, 512, 768] as const;

/** The thumbnail size asked (?size=), clamped to the next allowed one; 512 when missing or not a number. */
export function thumbnailSize(raw: string | null): (typeof THUMBNAIL_SIZES)[number] {
  const asked = Number(raw);
  if (!raw || !Number.isFinite(asked)) return 512;
  return THUMBNAIL_SIZES.find((size) => size >= asked) ?? 768;
}

/**
 * A JPEG thumbnail of an image document, or of page 1 of a PDF, fitting in `size` pixels; made once per checksum and
 * size, then read from the page cache. Null for another format.
 */
export async function documentThumbnail(
  document: FileDocument & Pick<Document, "format">,
  size: (typeof THUMBNAIL_SIZES)[number],
  download: Download = downloadDriveFile,
): Promise<Buffer | null> {
  if (!["PNG", "JPEG", "PDF"].includes(document.format)) return null;

  const key = pageCacheKey(document.id, document.checksum);
  const cached = path.join(PAGE_CACHE_PATH, `${key}-thumb-${size}.jpg`);
  const hit = await readFile(cached).catch(() => null);
  if (hit) return hit;

  const filePath = await documentFile(document, download);
  const source = document.format === "PDF" ? await renderPdfPage(filePath, 1, key) : filePath;
  const thumbnail = await sharp(source).rotate().resize(size, size, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();

  const temporary = `${cached}.${randomUUID()}.tmp`;
  await writeFile(temporary, thumbnail);
  await rename(temporary, cached);
  void trimPageCache();
  return thumbnail;
}
