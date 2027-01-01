import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { rm } from "node:fs/promises";
import { after, describe, it } from "node:test";

import {
  boxToFractions,
  imageType,
  locateText,
  PAGE_CACHE_PATH,
  parsePageNumber,
  parsePdfInfo,
  parseTesseractWords,
  pdfPageInfo,
  renderPdfPage,
  type Box,
  type OcrWords,
} from "./pages";

const near = (actual: Box | null, expected: Box) => {
  assert.ok(actual);
  for (const key of ["x", "y", "width", "height"] as const) {
    assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `${key}: ${actual[key]} != ${expected[key]}`);
  }
};

describe("page numbers", () => {
  it("accepts an integer from 1 up to the page count", () => {
    assert.equal(parsePageNumber("1"), 1);
    assert.equal(parsePageNumber("12", 12), 12);
    for (const raw of ["0", "-1", "1.5", "01", "abc", "", "1e3", "13"]) assert.equal(parsePageNumber(raw, 12), null, raw);
  });
});

describe("pdfinfo output", () => {
  const output = "Pages:           2\nPage    1 size:  595 x 842 pts (A4)\nPage    1 rot:   0\nPage    2 size:  595.3 x 336 pts\nPage    2 rot:   90\n";

  it("reads the page count, size and rotation of a page", () => {
    assert.deepEqual(parsePdfInfo(output, 1), { pages: 2, width: 595, height: 842, rotation: 0 });
    assert.deepEqual(parsePdfInfo(output, 2), { pages: 2, width: 595.3, height: 336, rotation: 90 });
  });

  it("is null for a page it does not list", () => {
    assert.equal(parsePdfInfo(output, 3), null);
    assert.equal(parsePdfInfo("garbage", 1), null);
  });
});

describe("chunk box to fractions", () => {
  const page = { width: 600, height: 800, rotation: 0 };

  it("turns points from the bottom left into fractions from the top left, padded", () => {
    // 60 pt from the left, its top 80 pt under the top of the page.
    near(boxToFractions({ x: 60, y: 640, width: 300, height: 80 }, page, 0), { x: 0.1, y: 0.1, width: 0.5, height: 0.1 });
    near(boxToFractions({ x: 60, y: 640, width: 300, height: 80 }, page, 0.02), { x: 0.08, y: 0.08, width: 0.54, height: 0.14 });
  });

  it("keeps the box in the page", () => {
    near(boxToFractions({ x: -10, y: 700, width: 700, height: 200 }, page, 0.015), { x: 0, y: 0, width: 1, height: 0.14 });
    assert.equal(boxToFractions({ x: 700, y: 0, width: 10, height: 10 }, page, 0), null);
  });

  it("gives no box on a rotated page or an empty one", () => {
    for (const rotation of [90, 180, 270]) assert.equal(boxToFractions({ x: 60, y: 640, width: 300, height: 80 }, { ...page, rotation }), null);
    assert.equal(boxToFractions({ x: 0, y: 0, width: 1, height: 1 }, { width: 0, height: 0, rotation: 0 }), null);
  });
});

describe("image chunk location", () => {
  const tsv = [
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
    "1\t1\t0\t0\t0\t0\t0\t0\t1000\t2000\t-1\t",
    "2\t1\t1\t0\t0\t0\t100\t100\t800\t300\t-1\t",
    ...[
      // Line 1, y 100
      ["Le", 100, 100], ["régiment", 150, 100], ["quitte", 300, 100], ["Verdun", 420, 100],
      // Line 2, y 150
      ["à", 100, 150], ["l'aube", 130, 150], ["du", 250, 150], ["vingt", 300, 150], ["mars.", 400, 150],
      // Far below, y 1500
      ["Signature", 100, 1500], ["du", 300, 1500], ["colonel", 360, 1500], ["Dupont", 500, 1500],
    ].map(([text, left, top]) => `5\t1\t1\t1\t1\t1\t${left}\t${top}\t100\t40\t90\t${text}`),
  ].join("\n");
  const ocr = parseTesseractWords(tsv);

  it("reads the words and the image size", () => {
    assert.equal(ocr.width, 1000);
    assert.equal(ocr.height, 2000);
    assert.equal(ocr.words.length, 13);
    assert.deepEqual(ocr.words[1], { text: "régiment", box: { x: 150, y: 100, width: 100, height: 40 } });
  });

  it("finds an exact passage spanning two lines: the union of its words", () => {
    near(locateText("Le régiment quitte Verdun à l'aube du vingt mars.", ocr, 0), { x: 0.13, y: 0.05, width: 0.39, height: 0.045 });
  });

  it("tolerates case, accents and OCR typos on some words", () => {
    near(locateText("LE REGIMENT quite Verdun, a l'aube du vingt mars", ocr, 0), { x: 0.13, y: 0.05, width: 0.39, height: 0.045 });
  });

  it("finds a passage elsewhere on the image", () => {
    near(locateText("Signature du colonel Dupont", ocr, 0), { x: 0.1, y: 0.75, width: 0.5, height: 0.02 });
  });

  it("gives no box when too little matches", () => {
    assert.equal(locateText("Une tout autre histoire sans rapport aucun", ocr), null);
    // Two words only.
    assert.equal(locateText("colonel Dupont", ocr), null);
    assert.equal(locateText("Le régiment quitte Verdun", { width: 0, height: 0, words: [] } satisfies OcrWords), null);
  });
});

const MIXED_PDF = path.resolve("src/lib/rag/indexing/__fixtures__/mixed.pdf");
const hasPoppler = (() => {
  try {
    execFileSync("pdfinfo", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("PDF pages with real Poppler", { skip: !hasPoppler && "pdfinfo / pdftoppm not installed" }, () => {
  const key = `test-${process.pid}-${Date.now()}`;
  after(() => rm(path.join(PAGE_CACHE_PATH, `${key}-1`), { force: true }));

  it("measures a page, none after the last", async () => {
    assert.deepEqual(await pdfPageInfo(MIXED_PDF, 2, key), { pages: 2, width: 595, height: 336, rotation: 0 });
    assert.equal(await pdfPageInfo(MIXED_PDF, 3, key), null);
  });

  it("renders a page once, then reads it from the cache", async () => {
    const image = await renderPdfPage(MIXED_PDF, 1, key);
    assert.equal(imageType(image), "image/png");
    assert.deepEqual(await renderPdfPage("missing.pdf", 1, key), image);
  });
});
