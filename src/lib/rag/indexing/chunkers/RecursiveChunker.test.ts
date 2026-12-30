import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mergePageBlocks, mergeShortChunks, RecursiveCharacterChunker } from "./RecursiveChunker";

const LONG = "Le carburateur se règle avec la vis de richesse.";

const chunk = (text: string, pageNumber: number) => ({ position: pageNumber - 1, text, pageNumber });

describe("mergeShortChunks", () => {
    it("keeps chunks long enough as they are", () => {
        const chunks = [chunk(LONG, 1), chunk(LONG, 2)];

        assert.deepEqual(mergeShortChunks(chunks), chunks);
    });

    it("merges a short chunk into the next one, which keeps its page, and renumbers", () => {
        assert.deepEqual(mergeShortChunks([chunk("RENAULI", 1), chunk(LONG, 2), chunk(LONG, 3)]), [
            { position: 0, text: `RENAULI\n\n${LONG}`, pageNumber: 2 },
            { position: 1, text: LONG, pageNumber: 3 },
        ]);
    });

    it("merges consecutive short chunks together into the next one", () => {
        assert.deepEqual(mergeShortChunks([chunk("v", 1), chunk("- 3 -", 2), chunk(LONG, 3)]), [
            { position: 0, text: `v\n\n- 3 -\n\n${LONG}`, pageNumber: 3 },
        ]);
    });

    it("merges a short last chunk into the previous one", () => {
        assert.deepEqual(mergeShortChunks([chunk(LONG, 1), chunk("v", 2)]), [
            { position: 0, text: `${LONG}\n\nv`, pageNumber: 1 },
        ]);
    });

    it("keeps a document short as a whole as one chunk", () => {
        assert.deepEqual(mergeShortChunks([chunk("IMG 2041", 1), chunk("v", 2)]), [
            { position: 0, text: "IMG 2041\n\nv", pageNumber: 1 },
        ]);
        assert.deepEqual(mergeShortChunks([]), []);
    });
});

const paragraph = (index: number) => `Paragraphe ${index} : ${"le char Panther a été essayé sur route. ".repeat(3)}`.trim();

describe("RecursiveCharacterChunker", () => {
    const chunker = new RecursiveCharacterChunker({ chunkSize: 2000, chunkOverlap: 200 });

    it("fills a chunk with consecutive paragraphs up to chunkSize", async () => {
        const blocks = [{ text: "Dossier : RH 8-1588" }, ...Array.from({ length: 6 }, (_, index) => ({ text: paragraph(index) }))];

        const chunks = await chunker.chunk({ blocks });

        assert.equal(chunks.length, 1);
        assert.ok(chunks[0]!.text.startsWith("Dossier : RH 8-1588\n\nParagraphe 0"));
    });

    it("splits a long text into chunks of at most chunkSize, overlapping", async () => {
        const chunks = await chunker.chunk({ blocks: Array.from({ length: 40 }, (_, index) => ({ text: paragraph(index) })) });

        assert.ok(chunks.length > 1 && chunks.length < 6);
        assert.ok(chunks.every((chunk) => chunk.text.length <= 2000));
        // The overlap repeats the last paragraph of a chunk at the start of the next one.
        assert.ok(chunks[1]!.text.startsWith(chunks[0]!.text.split("\n\n").at(-1)!));
    });

    it("never merges two pages and keeps the page of each chunk", async () => {
        const chunks = await chunker.chunk({ blocks: [
            { text: paragraph(1), pageNumber: 1 },
            { text: paragraph(2), pageNumber: 1 },
            { text: paragraph(3), pageNumber: 2 },
        ] });

        assert.deepEqual(chunks.map(({ pageNumber, position }) => [position, pageNumber]), [[0, 1], [1, 2]]);
        assert.equal(chunks[0]!.text, `${paragraph(1)}\n\n${paragraph(2)}`);
    });
});

describe("mergePageBlocks", () => {
    it("merges the blocks of a page, their bounds as one box", () => {
        assert.deepEqual(mergePageBlocks([
            { text: "a", pageNumber: 3, bounds: { x: 10, y: 10, width: 10, height: 10 } },
            { text: "b", pageNumber: 3, bounds: { x: 0, y: 30, width: 5, height: 5 } },
            { text: "c", pageNumber: 4 },
        ]), [
            { text: "a\n\nb", pageNumber: 3, bounds: { x: 0, y: 10, width: 20, height: 25 } },
            { text: "c", pageNumber: 4, bounds: undefined },
        ]);
    });
});
