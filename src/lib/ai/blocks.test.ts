import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BLOCK_INSTRUCTIONS } from "./agent/prompt";
import { BLOCK_SCHEMA, BLOCK_SPECS, BLOCK_TYPES, blockSources, blockSpec, documentHref, pageHref, parseBlock, splitBlocks, type Block } from "./blocks";

const valid = {
  gallery: { type: "gallery", title: "Chars", items: [{ documentId: "d1", caption: "Char" }, { documentId: "d2" }] },
  timeline: { type: "timeline", items: [{ date: "juin 1944", title: "Débarquement", documentId: "d1", page: 3 }, { date: "1945", title: "Fin" }] },
  documents: { type: "documents", items: [{ documentId: "d1", name: "Rapport.pdf", page: 2, excerpt: "…", kind: "text" }] },
  comparison: { type: "comparison", columns: [{ label: "A" }, { label: "B" }], rows: [{ label: "Prix", values: ["10 €", "12 €"] }] },
  quote: { type: "quote", text: "Le régiment quitte Verdun.", documentId: "d1", name: "Journal.pdf", page: 4, kind: "text" },
  page_zoom: { type: "page_zoom", documentId: "d1", caption: "Signature", box: { x: 0.5, y: 0.8, width: 0.5, height: 0.2 } },
  people: { type: "people", title: "Soldats", items: [{ name: "Jean Dupont", role: "Sergent", dates: "1890–1916", unit: "151e RI", text: "…", documents: [{ documentId: "d1", name: "Fiche.pdf", page: 1 }] }, { name: "Paul Martin" }] },
  chart: { type: "chart", kind: "line", unit: "hommes", labels: ["1914", "1915"], series: [{ name: "A", values: [3200, 2100] }, { name: "B", values: [-1, 0.5] }] },
  steps: { type: "steps", items: [{ title: "Demander", status: "done" }, { title: "Attendre", text: "Un mois.", status: "current" }, { title: "Archiver" }] },
  callout: { type: "callout", tone: "uncertain", title: "Date incertaine", text: "L'OCR lit 1914 ou 1944." },
  suggestions: { type: "suggestions", items: ["Et après ?"] },
  compare_pages: { type: "compare_pages", left: { documentId: "d1", caption: "Avant" }, right: { documentId: "d2", page: 2 } },
};

const errorsOf = (value: unknown) => parseBlock(JSON.stringify(value)).errors;
const fence = (value: unknown) => `\`\`\`bebert-block\n${typeof value === "string" ? value : JSON.stringify(value)}\n\`\`\``;

describe("blocks", () => {
  it("accepts one valid block of each type", () => {
    for (const block of Object.values(valid)) assert.deepEqual(parseBlock(JSON.stringify(block)), { block });
  });

  it("rejects what breaks a schema, in French", () => {
    // Unknown keys, at the top and in an item: no URL can slip in.
    assert.ok(errorsOf({ ...valid.gallery, url: "https://x" })?.some((error) => error.includes('"url"')));
    assert.ok(errorsOf({ ...valid.gallery, items: [{ documentId: "d1", src: "https://x" }] }));
    assert.ok(errorsOf({ type: "video", items: [] }));
    // Counts and lengths.
    assert.match(errorsOf({ type: "gallery", items: [] })![0]!, /^items : Trop petit/);
    assert.ok(errorsOf({ ...valid.gallery, items: Array.from({ length: 13 }, () => ({ documentId: "d" })) }));
    assert.ok(errorsOf({ ...valid.timeline, items: [valid.timeline.items[0]] }));
    assert.ok(errorsOf({ ...valid.documents, items: [{ documentId: "d1", name: "x".repeat(201) }] }));
    assert.ok(errorsOf({ ...valid.comparison, columns: [{ label: "A" }] }));
    // A value per column.
    assert.deepEqual(errorsOf({ ...valid.comparison, rows: [{ label: "Prix", values: ["10 €"] }] }), ["rows : Chaque ligne doit avoir autant de valeurs que de colonnes"]);
    // An id is a path segment, never a path.
    assert.ok(errorsOf({ type: "gallery", items: [{ documentId: "../admin" }] }));
    assert.deepEqual(parseBlock("{"), { errors: ["JSON invalide"] });
  });

  it("rejects what breaks the newer schemas", () => {
    assert.ok(errorsOf({ ...valid.quote, text: "x".repeat(601) }));
    assert.ok(errorsOf({ ...valid.quote, url: "https://x" }));
    // A box stays in the page, in fractions.
    assert.deepEqual(errorsOf({ ...valid.page_zoom, box: { x: 0.8, y: 0, width: 0.5, height: 0.5 } }), ["box : La zone doit rester dans la page"]);
    assert.ok(errorsOf({ ...valid.page_zoom, box: { x: 0, y: 0, width: 0, height: 0.5 } }));
    assert.ok(errorsOf({ ...valid.page_zoom, box: { x: 10, y: 10, width: 100, height: 100 } }));
    assert.ok(errorsOf({ ...valid.page_zoom, chunkId: "c1" }));
    assert.ok(errorsOf({ ...valid.people, items: [] }));
    assert.ok(errorsOf({ ...valid.people, items: [{ name: "A", documents: Array.from({ length: 6 }, () => ({ documentId: "d", name: "n" })) }] }));
    assert.ok(errorsOf({ ...valid.people, items: [{ name: "A", documents: [{ documentId: "../x", name: "n" }] }] }));
    // A value per label, one or two series.
    assert.deepEqual(errorsOf({ ...valid.chart, series: [{ name: "A", values: [1] }] }), ["series : Chaque série doit avoir autant de valeurs que de libellés"]);
    assert.ok(errorsOf({ ...valid.chart, series: [...valid.chart.series, { name: "C", values: [1, 2] }] }));
    assert.ok(errorsOf({ ...valid.chart, labels: ["1914"], series: [{ name: "A", values: [1] }] }));
    assert.ok(errorsOf({ ...valid.chart, kind: "pie" }));
    assert.ok(errorsOf({ ...valid.chart, series: [{ name: "A", values: ["1", "2"] }] }));
    assert.ok(errorsOf({ ...valid.steps, items: [{ title: "Seul" }] }));
    assert.ok(errorsOf({ ...valid.steps, items: [{ title: "A", status: "late" }, { title: "B" }] }));
    assert.ok(errorsOf({ ...valid.callout, tone: "danger" }));
    assert.ok(errorsOf({ type: "callout", tone: "note" }));
    assert.ok(errorsOf({ type: "suggestions", items: [] }));
    assert.ok(errorsOf({ type: "suggestions", items: ["a", "b", "c", "d", "e"] }));
    assert.ok(errorsOf({ type: "suggestions", items: ["x".repeat(121)] }));
    assert.ok(errorsOf({ ...valid.compare_pages, right: undefined }));
    assert.ok(errorsOf({ ...valid.compare_pages, left: { documentId: "d1", src: "https://x" } }));
  });

  it("each block has a spec whose example is valid, in the one-line prompt and in get_block_spec", () => {
    assert.deepEqual(BLOCK_TYPES, BLOCK_SCHEMA.options.map((option) => option.shape.type.value));
    for (const type of BLOCK_TYPES) {
      assert.deepEqual(parseBlock(JSON.stringify(BLOCK_SPECS[type].example)).errors, undefined, type);
      assert.match(BLOCK_INSTRUCTIONS, new RegExp(`^- ${type}, pour `, "m"));
      assert.match(blockSpec(type), /"additionalProperties":false/);
    }
  });

  it("splits an answer around its valid blocks, an invalid one stays a code block", () => {
    const answer = `Voici.\n\n${fence(valid.gallery)}\n\nPuis.\n\n${fence("{pas du json}")}\n\nFin.`;
    assert.deepEqual(splitBlocks(answer), [
      { kind: "markdown", text: "Voici.\n\n" },
      { kind: "block", block: valid.gallery },
      { kind: "markdown", text: `\n\nPuis.\n\n${fence("{pas du json}")}\n\nFin.` },
    ]);
    assert.deepEqual(splitBlocks(fence(valid.comparison).replaceAll("\n", "\r\n")), [{ kind: "block", block: valid.comparison }]);
    assert.deepEqual(splitBlocks("```js\nconst a = 1;\n```"), [{ kind: "markdown", text: "```js\nconst a = 1;\n```" }]);
  });

  it("a block still open while streaming is pending, not raw JSON", () => {
    const open = `Voici.\n\n\`\`\`bebert-block\n{"type":"gallery","items":[{"docu`;
    assert.deepEqual(splitBlocks(open, { streaming: true }), [{ kind: "markdown", text: "Voici.\n\n" }, { kind: "pending" }]);
    assert.deepEqual(splitBlocks("Voici.\n```beb", { streaming: true }), [{ kind: "markdown", text: "Voici." }, { kind: "pending" }]);
    assert.deepEqual(splitBlocks("Voici.\n```js", { streaming: true }), [{ kind: "markdown", text: "Voici.\n```js" }]);
    // Done but never closed: read to the end like Markdown does.
    assert.deepEqual(splitBlocks(`\`\`\`bebert-block\n${JSON.stringify(valid.gallery)}`), [{ kind: "block", block: valid.gallery }]);
    assert.deepEqual(splitBlocks(open), [{ kind: "markdown", text: open }]);
  });

  it("shows a page by the number of a cited excerpt, or by a document id, never both", () => {
    const zoom = { type: "page_zoom", source: 2, caption: "Signature" };
    const compare = { type: "compare_pages", left: { source: 1 }, right: { documentId: "d2", page: 3 } };
    assert.deepEqual(parseBlock(JSON.stringify(zoom)), { block: zoom });
    assert.deepEqual(parseBlock(JSON.stringify(compare)), { block: compare });
    assert.deepEqual(blockSources(zoom as Block), [2]);
    assert.deepEqual(blockSources(compare as Block), [1]);
    assert.deepEqual(blockSources(valid.gallery as Block), []);
    // Mixed, empty or out of range.
    assert.deepEqual(errorsOf({ ...zoom, documentId: "d1" }), ["Donner soit source seul, soit documentId"]);
    assert.ok(errorsOf({ ...zoom, page: 2 }));
    assert.ok(errorsOf({ ...zoom, box: { x: 0, y: 0, width: 0.5, height: 0.5 } }));
    assert.ok(errorsOf({ type: "page_zoom", caption: "Rien" }));
    assert.ok(errorsOf({ ...zoom, source: 0 }));
    assert.ok(errorsOf({ ...zoom, source: 51 }));
    assert.ok(errorsOf({ ...zoom, source: 1.5 }));
    assert.ok(errorsOf({ ...zoom, chunkId: "c1" }));
    assert.ok(errorsOf({ ...compare, left: { source: 1, documentId: "d1" } }));
    assert.ok(errorsOf({ ...compare, left: { source: 1, page: 2 } }));
    assert.ok(errorsOf({ ...compare, left: { caption: "Rien" } }));
    assert.ok(errorsOf({ ...compare, left: { source: 1, chunkId: "c1" } }));
  });

  it("a block showing an excerpt the answer was not given stays a code block", () => {
    const zoom = { type: "page_zoom", source: 3 };
    assert.deepEqual(splitBlocks(fence(zoom), { sourceCount: 3 }), [{ kind: "block", block: zoom }]);
    assert.deepEqual(splitBlocks(fence(zoom), { sourceCount: 2 }), [{ kind: "markdown", text: fence(zoom) }]);
    const compare = { type: "compare_pages", left: { documentId: "d1" }, right: { source: 4 } };
    assert.deepEqual(splitBlocks(fence(compare), { sourceCount: 0 }), [{ kind: "markdown", text: fence(compare) }]);
  });

  it("links a document by its id only", () => {
    assert.equal(documentHref("d1"), "/api/documents/d1");
    assert.equal(documentHref("d1", 3), "/api/documents/d1#page=3");
    assert.equal(pageHref("d1"), "/api/documents/d1/pages/1");
    assert.equal(pageHref("d1", 3), "/api/documents/d1/pages/3");
  });
});

describe("comparison with its row labels' column", () => {
  const block = (columns: string[], values: string[]) =>
    JSON.stringify({ type: "comparison", columns: columns.map((label) => ({ label })), rows: [{ label: "Toit", values }] });

  it("turns a first column the rows are one value short of into rowHeader", () => {
    const { block: parsed } = parseBlock(block(["Zone", "Tiger I", "Tiger II"], ["25 mm", "40 mm"]));
    assert.ok(parsed?.type === "comparison");
    assert.equal(parsed.rowHeader, "Zone");
    assert.deepEqual(parsed.columns.map((column) => column.label), ["Tiger I", "Tiger II"]);
  });

  it("keeps a comparison whose rows fill every column", () => {
    const { block: parsed } = parseBlock(block(["Tiger I", "Tiger II"], ["25 mm", "40 mm"]));
    assert.ok(parsed?.type === "comparison");
    assert.equal(parsed.rowHeader, undefined);
  });

  it("still refuses rows of any other length", () => {
    assert.ok(parseBlock(block(["Zone", "Tiger I", "Tiger II"], ["25 mm"])).errors);
  });
});
