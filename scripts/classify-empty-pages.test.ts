import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";

import { createTestDatabase } from "@/lib/test-database";

// A database of its own (src/lib/test-database.ts): created before the modules reading DATABASE_URL are loaded.
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const database = createTestDatabase("empty-pages");

let prisma: typeof import("@/lib/prisma").prisma;
let script: typeof import("./classify-empty-pages");
let collections: typeof import("@/lib/qdrant/collections");
let indexing: typeof import("@/lib/queries/admin-indexing");
let pipeline: typeof import("@/lib/pipeline/parameters");
let config: typeof import("@/lib/pipeline/config");
let defaults: typeof import("@/lib/pipeline/default");

// The documents whose Qdrant points were deleted: Qdrant is not reachable from the tests.
const deletedPoints: string[] = [];
const VISION = { mode: "vision" as const, description: { providerId: "", modelName: "" }, providerId: "anthropic-id", modelName: "claude-haiku-5-5" };

describe("empty pages", () => {
    let parameters: import("@/lib/pipeline/parameters").PipelineParameters;
    let asked: string[] = [];
    const run = (dryRun: boolean) => script.classifyEmptyPages({
        dryRun,
        concurrency: 2,
        prices: { input: 0.1, output: 0.5 },
        classify: async (_vision, description) => {
            asked.push(description);
            return description.includes("vierge");
        },
        log: () => {},
    });

    before(async () => {
        ({ prisma } = await import("@/lib/prisma"));
        script = await import("./classify-empty-pages");
        collections = await import("@/lib/qdrant/collections");
        indexing = await import("@/lib/queries/admin-indexing");
        pipeline = await import("@/lib/pipeline/parameters");
        config = await import("@/lib/pipeline/config");
        defaults = await import("@/lib/pipeline/default");
        const { qdrant } = await import("@/lib/qdrant/client");
        mock.method(qdrant, "collectionExists", async () => ({ exists: true }));
        mock.method(qdrant, "delete", async (_collection: string, { filter }: { filter: { must: { match: { value: string } }[] } }) => {
            deletedPoints.push(filter.must[0]!.match.value);
            return {};
        });

        parameters = { ...defaults.defaultPipelineParameters, extraction: { ...defaults.defaultPipelineParameters.extraction, vision: VISION } };
        await prisma.pipelineParameters.create({ data: { id: 1, parameters: JSON.stringify(parameters) } });
        const read = pipeline.chunkingSignature(parameters, "JPEG", await config.getVisionModel(parameters.extraction));

        for (const user of ["user-archives", "user-blank"]) {
            await prisma.user.create({ data: { id: user, name: user, email: `${user}@example.com` } });
        }
        const image = (id: string, chunk: string, userId = "user-archives", indexingStatus: "PROCESSED" | "NEEDREINDEX" = "PROCESSED") => prisma.document.create({
            data: {
                id, userId, displayName: `${id}.jpg`, format: "JPEG", checksum: id, sourceType: "LOCAL", indexingStatus, chunkedWith: read,
                chunks: { create: [{ position: 0, text: `Image : ${id}\nFichier : ${id}.jpg${chunk}` }] },
            },
        });
        await image("blank", "\n\nDescription : Scan d'une page vierge de papier crème.");
        await image("photo", "\n\nDescription : Photographie d'un canon.\n\nTranscription : 10,5 cm");
        // Its title was written by someone: informative without asking.
        await image("titled", "\nTitre : Canon\n\nDescription : Page vierge.");
        // The only other document of its user is to reindex: its collection holds stale vectors alone.
        await image("blank-alone", "\n\nDescription : Verso vierge.", "user-blank");
        await image("outdated", "\n\nDescription : Plan d'un moteur.", "user-blank", "NEEDREINDEX");
        await prisma.document.create({ data: { id: "report", userId: "user-archives", displayName: "report.pdf", format: "PDF", checksum: "report", sourceType: "LOCAL", indexingStatus: "PROCESSED", chunkedWith: pipeline.chunkingSignature(parameters) } });
    });

    after(async () => {
        await prisma.$disconnect();
        await database.drop();
    });

    const state = async () => Object.fromEntries((await prisma.document.findMany({
        select: { id: true, emptyContent: true, indexingStatus: true, _count: { select: { chunks: true } } },
    })).map(({ id, emptyContent, indexingStatus, _count }) => [id, { emptyContent, indexingStatus, chunks: _count.chunks }]));

    it("reads the description after the name, never when people wrote metadata", () => {
        assert.equal(script.visionText("Image : a\nFichier : a.jpg\n\nDescription : Plan.\n\nTranscription : X"), "Description : Plan.\n\nTranscription : X");
        assert.equal(script.visionText("Image : a\nFichier : a.jpg\nTitre : Plan\n\nDescription : Page vierge."), null);
        assert.equal(script.visionText("Image : a\nFichier : a.jpg"), null);
    });

    it("--dry-run classifies the images read by the vision model from their description, writing nothing", async () => {
        const before = await state();
        const result = await run(true);

        assert.deepEqual(result.empty.sort(), ["blank", "blank-alone"]);
        assert.deepEqual(result.informative.sort(), ["outdated", "photo", "titled"]);
        assert.equal(asked.length, 4);
        assert.deepEqual(await state(), before);
        assert.deepEqual(deletedPoints, []);
    });

    it("applies: an empty page keeps no chunk nor point and stays indexed, then nothing is left to classify", async () => {
        asked = [];
        await run(false);
        const after = await state();

        assert.deepEqual(after["blank"], { emptyContent: true, indexingStatus: "PROCESSED", chunks: 0 });
        assert.deepEqual(after["photo"], { emptyContent: false, indexingStatus: "PROCESSED", chunks: 1 });
        assert.deepEqual(after["titled"], { emptyContent: false, indexingStatus: "PROCESSED", chunks: 1 });
        assert.equal(after["report"]!.emptyContent, null);
        assert.deepEqual(deletedPoints.sort(), ["blank", "blank-alone"]);

        asked = [];
        assert.deepEqual(await run(false), { empty: [], informative: [], failed: 0 });
        assert.deepEqual(asked, []);
    });

    it("an empty page is not to reindex, and does not keep a collection of stale vectors", async () => {
        const current = indexing.currentChunking(parameters, await config.getVisionModel(parameters.extraction));
        const stale = await prisma.document.findMany({ where: indexing.staleDocumentsWhere(current), select: { id: true } });

        assert.deepEqual(stale.map(({ id }) => id).sort(), ["outdated"]);
        assert.deepEqual(await collections.usersWithOnlyStaleVectors(), ["user-blank"]);
    });
});
