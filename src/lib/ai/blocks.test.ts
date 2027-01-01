import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { documentHref, parseBlock, splitBlocks } from "./blocks";

const valid = {
  gallery: { type: "gallery", title: "Chars", items: [{ documentId: "d1", caption: "Char" }, { documentId: "d2" }] },
  timeline: { type: "timeline", items: [{ date: "juin 1944", title: "Débarquement", documentId: "d1", page: 3 }, { date: "1945", title: "Fin" }] },
  documents: { type: "documents", items: [{ documentId: "d1", name: "Rapport.pdf", page: 2, excerpt: "…", kind: "text" }] },
  comparison: { type: "comparison", columns: [{ label: "A" }, { label: "B" }], rows: [{ label: "Prix", values: ["10 €", "12 €"] }] },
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

  it("links a document by its id only", () => {
    assert.equal(documentHref("d1"), "/api/documents/d1");
    assert.equal(documentHref("d1", 3), "/api/documents/d1#page=3");
  });
});
