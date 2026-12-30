import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildExcerpts, buildRagContext as formatExcerpts, joinChunks } from "./context";
import { RecursiveCharacterChunker } from "./indexing/chunkers/RecursiveChunker";
import type { RetrievedChunk } from "./retrieval/retriever";

const chunk = (fields: Partial<RetrievedChunk> & Pick<RetrievedChunk, "position" | "content">): RetrievedChunk => ({
    chunkId: `c${fields.position}`,
    documentId: "catalogue",
    documentName: "Catalogue Celtaquatre.pdf",
    pageNumber: 12,
    hit: true,
    score: 0.8,
    ...fields,
});

const buildRagContext = (chunks: RetrievedChunk[]) =>
    formatExcerpts(buildExcerpts(chunks).map((excerpt, index) => ({ number: index + 1, excerpt })));

// Context without the instructions paragraphs, before and after the excerpts.
const excerpts = (context: string) => context.slice(context.indexOf('<document extrait="1" '), context.lastIndexOf("\n\nDans ta réponse"));

describe("joinChunks", () => {
    it("rebuilds the original text from the chunker output", async () => {
        const text = Array.from({ length: 30 }, (_, index) =>
            `X.6.011.${200 + index} - Soupape numéro ${index} du moteur`).join("\n");

        const chunks = await new RecursiveCharacterChunker({ chunkSize: 200, chunkOverlap: 60 })
            .chunk({ blocks: [{ text }] });

        assert.ok(chunks.length > 3);
        assert.equal(chunks.map((c) => c.text).reduce(joinChunks), text);
    });

    it("keeps both texts when they do not overlap", () => {
        assert.equal(joinChunks("Soupape d'admission", "Ressort de soupape"), "Soupape d'admission\nRessort de soupape");
    });
});

describe("buildRagContext", () => {
    it("is empty without chunks", () => {
        assert.equal(buildRagContext([]), "");
    });

    it("tells the model the excerpts are partial", () => {
        assert.match(buildRagContext([chunk({ position: 0, content: "Texte" })]), /la fin d'un extrait n'est pas la fin du document/);
    });

    it("merges consecutive chunks into one excerpt with its document and pages", () => {
        const context = buildRagContext([
            chunk({ position: 4, content: "Fin de la page 12, partie commune avec la suite.", pageNumber: 12 }),
            chunk({ position: 3, content: "Début de la page 12. Fin de la page 12, partie commune", pageNumber: 12 }),
            chunk({ position: 5, content: "Page 13.", pageNumber: 13 }),
        ]);

        assert.equal(
            excerpts(context),
            '<document extrait="1" id="catalogue" nom="Catalogue Celtaquatre.pdf" pages="12-13">\n' +
            "Début de la page 12. Fin de la page 12, partie commune avec la suite.\n\nPage 13.\n</document>",
        );
    });

    it("keeps separate excerpts for gaps and other documents, the most relevant first", () => {
        const context = buildRagContext([
            chunk({ position: 1, content: "Peu pertinent", score: 0.6 }),
            chunk({ position: 8, content: "Très pertinent", score: 0.9 }),
            chunk({ position: 2, content: "Image", documentId: "photo", documentName: "char.png", pageNumber: null, score: 0.7 }),
        ]);

        assert.equal(
            excerpts(context),
            '<document extrait="1" id="catalogue" nom="Catalogue Celtaquatre.pdf" page="12">\nTrès pertinent\n</document>\n\n' +
            '<document extrait="2" id="photo" nom="char.png">\nImage\n</document>\n\n' +
            '<document extrait="3" id="catalogue" nom="Catalogue Celtaquatre.pdf" page="12">\nPeu pertinent\n</document>',
        );
    });

    it("points each excerpt to its best search result, not to a neighbour", () => {
        const [excerpt] = buildExcerpts([
            chunk({ position: 3, content: "Voisin avant", hit: false, pageNumber: 11 }),
            chunk({ position: 4, content: "Résultat", pageNumber: 12 }),
            chunk({ position: 5, content: "Voisin après", hit: false, pageNumber: 13 }),
        ]);

        assert.deepEqual([excerpt.chunkId, excerpt.chunkPage], ["c4", 12]);
    });
});
