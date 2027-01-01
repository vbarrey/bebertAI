import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { after, describe, it } from "node:test";

import sharp from "sharp";

import { documentFile, DocumentFileError, documentThumbnail, filesToEvict, thumbnailSize, type FileDocument } from "./file";
import { PAGE_CACHE_PATH, pageCacheKey } from "./pages";
import { getDocumentFilePath } from "./storage";
import { MAX_FILE_SIZE } from "./upload-limits";
import { GoogleDriveApiError } from "@/lib/google-drive/client";
import { GoogleDriveAuthError } from "@/lib/google-drive/auth";

const drive = (id: string): FileDocument => ({
  id, userId: "user", sourceType: "GOOGLE_DRIVE", storagePath: null, sourceRef: "drive-file", checksum: "a".repeat(64),
});
const stream = (...parts: Uint8Array[]) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (const part of parts) controller.enqueue(part);
    controller.close();
  },
});

describe("documentFile", () => {
  const ids: string[] = [];
  const test = (id: string) => (ids.push(id), drive(id));
  after(() => Promise.all(ids.map((id) => rm(path.join(PAGE_CACHE_PATH, `${pageCacheKey(id, "a".repeat(64))}-file`), { force: true }))));

  it("gives a local document's stored file", async () => {
    const document: FileDocument = { ...drive("local"), sourceType: "LOCAL", storagePath: "x.pdf", sourceRef: null };
    assert.equal(await documentFile(document, () => assert.fail("no download")), getDocumentFilePath("x.pdf"));
  });

  it("downloads a Drive file once with its owner's connection, concurrent requests sharing it", async () => {
    const calls: [string, string][] = [];
    const download = async (userId: string, fileId: string) => {
      calls.push([userId, fileId]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return stream(Buffer.from("con"), Buffer.from("tent"));
    };
    const document = test("shared");

    const [first, second] = await Promise.all([documentFile(document, download), documentFile(document, download)]);
    assert.equal(first, second);
    assert.equal(await readFile(first, "utf8"), "content");
    // Cached: no second download.
    assert.equal(await documentFile(document, download), first);
    assert.deepEqual(calls, [["user", "drive-file"]]);
  });

  it("refuses a file over the size limit and keeps nothing of it", async () => {
    const document = test("large");
    const part = new Uint8Array(MAX_FILE_SIZE / 4 + 1);
    const error = await documentFile(document, async () => stream(part, part, part, part)).catch((caught) => caught);
    assert.ok(error instanceof DocumentFileError);
    assert.equal(error.status, 413);
    await assert.rejects(readFile(path.join(PAGE_CACHE_PATH, `${pageCacheKey("large", "a".repeat(64))}-file`)));
  });

  it("maps Drive errors to 404 (gone, no access, disconnected) or 502, without Drive's message", async () => {
    const status = (error: unknown) => documentFile(test(`error-${ids.length}`), async () => { throw error; })
      .then(() => assert.fail("no error"), (caught: DocumentFileError) => {
        assert.doesNotMatch(caught.message, /secret/);
        return caught.status;
      });
    assert.equal(await status(new GoogleDriveApiError(404, "gone secret")), 404);
    assert.equal(await status(new GoogleDriveApiError(403, "forbidden secret")), 404);
    assert.equal(await status(new GoogleDriveAuthError("token secret revoked")), 404);
    assert.equal(await status(new GoogleDriveApiError(500, "secret")), 502);
    assert.equal(await status(new TypeError("fetch failed secret")), 502);
  });

  it("is a 404 for a document without a file", async () => {
    const error = await documentFile({ ...drive("none"), sourceRef: null }).catch((caught) => caught);
    assert.equal(error.status, 404);
  });
});

describe("thumbnails", () => {
  const document = { ...drive("thumb"), format: "PNG" as const };
  const key = pageCacheKey("thumb", "a".repeat(64));
  after(() => Promise.all([`${key}-file`, `${key}-thumb-256.jpg`].map((name) => rm(path.join(PAGE_CACHE_PATH, name), { force: true }))));

  it("makes a JPEG fitting in the size of a Drive image, then reads it from the cache", async () => {
    const png = await sharp({ create: { width: 1000, height: 500, channels: 3, background: "#fc0" } }).png().toBuffer();
    let downloads = 0;
    const download = async () => (downloads++, stream(png));

    const thumbnail = await documentThumbnail(document, 256, download);
    assert.ok(thumbnail);
    const { format, width, height } = await sharp(thumbnail).metadata();
    assert.deepEqual({ format, width, height }, { format: "jpeg", width: 256, height: 128 });
    assert.deepEqual(await documentThumbnail(document, 256, download), thumbnail);
    assert.equal(downloads, 1);
    assert.equal(await documentThumbnail({ ...document, format: "DOCX" }, 256, download), null);
  });
});

describe("page cache eviction", () => {
  const files = [
    { name: "new", size: 40, usedAt: 3 },
    { name: "old", size: 30, usedAt: 1 },
    { name: "mid", size: 30, usedAt: 2 },
  ];

  it("deletes the least recently used files until the cache holds the limit", () => {
    assert.deepEqual(filesToEvict(files, 100), []);
    assert.deepEqual(filesToEvict(files, 70), ["old"]);
    assert.deepEqual(filesToEvict(files, 69), ["old", "mid"]);
    assert.deepEqual(filesToEvict(files, 0), ["old", "mid", "new"]);
  });
});

describe("thumbnail sizes", () => {
  it("clamps the size asked to the next allowed one, 512 by default", () => {
    assert.equal(thumbnailSize(null), 512);
    assert.equal(thumbnailSize("abc"), 512);
    assert.equal(thumbnailSize("1"), 256);
    assert.equal(thumbnailSize("256"), 256);
    assert.equal(thumbnailSize("300"), 512);
    assert.equal(thumbnailSize("768"), 768);
    assert.equal(thumbnailSize("5000"), 768);
  });
});
