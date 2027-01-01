import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { env } from "@/lib/env";
import { getOcrLanguages, run } from "@/lib/rag/indexing/ocr";

// The rendered pages of PDFs and the zones found on images: next to the documents, out of their backup (scripts/
// backup.ts tars the documents folder).
export const PAGE_CACHE_PATH = path.resolve(/*turbopackIgnore: true*/ env.DOCUMENTS_STORAGE_PATH, "..", "page-cache");
// Enough to read a page on a screen, a few hundred KB.
const RENDER_DPI = 110;
// A JPEG replaces the PNG of a heavy page (a scan) when it is well under it.
const PNG_MAX_BYTES = 500_000;
// pdftoppm and Tesseract runs at once.
const MAX_RENDERS = 2;
// Around the chunk's box, in fractions of the page.
const ZONE_MARGIN = 0.015;

export type PdfPageInfo = { pages: number; width: number; height: number; rotation: number };
export type Box = { x: number; y: number; width: number; height: number };

/** A page number of the URL: an integer from 1, at most `pageCount` when known. */
export function parsePageNumber(raw: string, pageCount = Number.MAX_SAFE_INTEGER): number | null {
  if (!/^[1-9]\d{0,5}$/.test(raw)) return null;
  const page = Number(raw);
  return page <= pageCount ? page : null;
}

/** The page count and the size (points) and rotation of page `page`, from `pdfinfo -f N -l N`; null without them. */
export function parsePdfInfo(output: string, page: number): PdfPageInfo | null {
  const pages = /^Pages:\s+(\d+)/m.exec(output);
  const size = new RegExp(String.raw`^Page\s+${page} size:\s+([\d.]+) x ([\d.]+) pts`, "m").exec(output);
  const rotation = new RegExp(String.raw`^Page\s+${page} rot:\s+(\d+)`, "m").exec(output);
  if (!pages || !size) return null;
  return { pages: Number(pages[1]), width: Number(size[1]), height: Number(size[2]), rotation: Number(rotation?.[1] ?? 0) % 360 };
}

/**
 * A chunk's box (PDF points, bottom-left origin) as fractions of its page from the top left corner, padded and kept in
 * the page. Null on a rotated page: the rendered page is turned, the box not.
 */
export function boxToFractions(box: Box, page: Pick<PdfPageInfo, "width" | "height" | "rotation">, margin = ZONE_MARGIN): Box | null {
  // Rotated pages: to map once a rotated PDF with chunks is at hand to check the coordinates against.
  if (page.rotation !== 0) return null;
  const top = page.height - (box.y + box.height);
  return fractions({ x: box.x, y: top, width: box.width, height: box.height }, page, margin);
}

/** A box from the top left corner (any unit) as padded fractions of its page of this size, kept in the page. */
function fractions(box: Box, page: { width: number; height: number }, margin: number): Box | null {
  if (page.width <= 0 || page.height <= 0) return null;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const left = clamp(box.x / page.width - margin);
  const right = clamp((box.x + box.width) / page.width + margin);
  const top = clamp(box.y / page.height - margin);
  const bottom = clamp((box.y + box.height) / page.height + margin);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export type OcrWords = { width: number; height: number; words: { text: string; box: Box }[] };

/** The words of Tesseract's TSV with their boxes (pixels, top left origin) and the image size. */
export function parseTesseractWords(tsv: string): OcrWords {
  const result: OcrWords = { width: 0, height: 0, words: [] };

  for (const row of tsv.split(/\r?\n/).slice(1)) {
    const columns = row.split("\t");
    if (columns.length < 12) continue;
    const [level, , , , , , x, y, width, height] = columns.slice(0, 10).map(Number);
    const text = columns.slice(11).join("\t").trim();

    if (level === 1) Object.assign(result, { width, height });
    else if (level === 5 && text) result.words.push({ text, box: { x, y, width, height } });
  }

  return result;
}

/** The words of a text to match, whatever the accents, case and punctuation; short ones (articles, OCR crumbs) left out. */
function tokens(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((token) => token.length >= 3);
}

/**
 * Where a chunk's text sits among the OCR words of its image: the window of OCR words, as long as the chunk, holding
 * the most of its distinct words; the box around its matched words, in padded fractions of the image. Null under 3
 * matched words or 40 % of the chunk's distinct words: the chunk's reading (the vision model) and Tesseract's differ
 * too much to point at a zone.
 */
export function locateText(chunkText: string, ocr: OcrWords, margin = ZONE_MARGIN): Box | null {
  const wanted = new Set(tokens(chunkText));
  const found = ocr.words.flatMap((word, index) => tokens(word.text).map((token) => ({ token, index })));
  const size = Math.max(1, tokens(chunkText).length);
  const counts = new Map<string, number>();
  let present = 0;
  let best = { present: 0, end: -1 };

  const count = (token: string, step: 1 | -1) => {
    if (!wanted.has(token)) return;
    const next = (counts.get(token) ?? 0) + step;
    counts.set(token, next);
    if (next === (step === 1 ? 1 : 0)) present += step;
  };

  for (let end = 0; end < found.length; end++) {
    count(found[end]!.token, 1);
    if (end >= size) count(found[end - size]!.token, -1);
    if (present > best.present) best = { present, end };
  }

  if (best.present < 3 || best.present < wanted.size * 0.4) return null;

  const matched = found.slice(Math.max(0, best.end - size + 1), best.end + 1).filter(({ token }) => wanted.has(token));
  const boxes = matched.map(({ index }) => ocr.words[index]!.box);
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return fractions({ x, y, width: right - x, height: bottom - y }, ocr, margin);
}

/**
 * Where `text` (a chunk, or a passage quoted by the answer) sits on an image: no box is stored for an image, the vision
 * model reads text only. Tesseract's words of the image are remembered in the page cache under `key` (a document and
 * its checksum): it runs once per image, whatever the passages looked for.
 */
export async function locateOnImage(
  imagePath: string,
  text: string,
  key: string,
  // The OCR languages of the pipeline, only read when Tesseract runs.
  ocrLanguages: () => Promise<readonly string[]>,
): Promise<Box | null> {
  const cached = path.join(PAGE_CACHE_PATH, `${key}-words.json`);
  const hit = await readFile(cached, "utf8").catch(() => null);
  if (hit) return locateText(text, JSON.parse(hit) as OcrWords);

  const words = await withRenderSlot(async () => {
    const languages = await getOcrLanguages(await ocrLanguages());
    // The same reading as the indexing's OCR (ocrImage), kept at word level.
    const tsv = await run("tesseract", [path.resolve(imagePath), "stdout", "-l", languages, "--psm", "1", "tsv"], { OMP_THREAD_LIMIT: "1" });
    return parseTesseractWords(tsv);
  });

  await mkdir(PAGE_CACHE_PATH, { recursive: true });
  await writeFile(cached, JSON.stringify(words));
  return locateText(text, words);
}

const infoCache = new Map<string, PdfPageInfo | null>();

/**
 * `pdfinfo` of a page, remembered by `key` (a document and its checksum): a few hundred entries at most. Null when
 * pdfinfo fails, a page after the last one included.
 */
export async function pdfPageInfo(filePath: string, page: number, key: string): Promise<PdfPageInfo | null> {
  const cacheKey = `${key}:${page}`;
  if (infoCache.has(cacheKey)) return infoCache.get(cacheKey)!;

  let output: string;
  try {
    output = await run("pdfinfo", ["-f", String(page), "-l", String(page), path.resolve(filePath)]);
  } catch (error) {
    console.warn(`pdfinfo failed on page ${page} of ${key}: ${(error as Error).message}`);
    return null;
  }

  const info = parsePdfInfo(output, page);
  if (infoCache.size >= 500) infoCache.delete(infoCache.keys().next().value!);
  infoCache.set(cacheKey, info);
  return info;
}

let renders = 0;
const waiting: (() => void)[] = [];

/** At most MAX_RENDERS pdftoppm or Tesseract at once: a gallery of pages does not fork one per image. */
async function withRenderSlot<T>(render: () => Promise<T>): Promise<T> {
  while (renders >= MAX_RENDERS) await new Promise<void>((resolve) => waiting.push(resolve));
  renders++;
  try {
    return await render();
  } finally {
    renders--;
    waiting.shift()?.();
  }
}

/** The content type of a rendered page, from its first bytes. */
export function imageType(image: Buffer): string {
  return image[0] === 0x89 ? "image/png" : "image/jpeg";
}

/** Page `page` of a PDF as a PNG or JPEG, rendered once per `key` (a document and its checksum) then read from the cache. */
export async function renderPdfPage(filePath: string, page: number, key: string): Promise<Buffer> {
  const cached = path.join(PAGE_CACHE_PATH, `${key}-${page}`);
  const hit = await readFile(cached).catch(() => null);
  if (hit) return hit;

  return withRenderSlot(async () => {
    await mkdir(PAGE_CACHE_PATH, { recursive: true });
    // In the cache folder: renamed into place on the same disk, never read half written.
    const directory = await mkdtemp(path.join(PAGE_CACHE_PATH, "render-"));

    try {
      const render = async (format: "png" | "jpeg") => {
        const prefix = path.join(directory, format);
        await run("pdftoppm", [
          `-${format}`,
          "-r", String(RENDER_DPI),
          "-f", String(page),
          "-l", String(page),
          "-singlefile",
          path.resolve(filePath),
          prefix,
        ]);
        return `${prefix}.${format === "png" ? "png" : "jpg"}`;
      };

      let output = await render("png");
      const pngSize = (await stat(output)).size;
      if (pngSize > PNG_MAX_BYTES) {
        const jpeg = await render("jpeg");
        if ((await stat(jpeg)).size < pngSize * 0.6) output = jpeg;
      }

      await rename(output, cached);
      return await readFile(cached);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

/** The cache key of a document's pages: a new file (another checksum) renders again. */
export function pageCacheKey(documentId: string, checksum: string): string {
  return `${documentId}-${checksum.replace(/\W/g, "").slice(0, 16)}`;
}
