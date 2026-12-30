import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";

import { createTestDatabase } from "@/lib/test-database";

// A database of its own (src/lib/test-database.ts): created before the modules reading DATABASE_URL are loaded.
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const database = createTestDatabase("instance-config");

// Loaded in before(): the project compiles to CommonJS, without top-level await.
let prisma: typeof import("@/lib/prisma").prisma;
let runtime: typeof import("@/lib/pipeline/runtime");
let documents: typeof import("@/lib/mutations/document");
let collections: typeof import("@/lib/qdrant/collections");

describe("instance config", () => {
  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    runtime = await import("@/lib/pipeline/runtime");
    documents = await import("@/lib/mutations/document");
    collections = await import("@/lib/qdrant/collections");

    for (const name of ["alice", "bob", "carol"]) {
      await prisma.user.create({ data: { id: `user-${name}`, name, email: `${name}@example.com` } });
    }
  });

  after(async () => {
    await prisma.$disconnect();
    await database.drop();
  });

  const createDocument = (id: string, userId: string, indexingStatus: "PROCESSED" | "PROCESSING" | "FAILED" | "NEEDREINDEX") =>
    prisma.document.create({ data: { id, userId, displayName: id, format: "TXT", checksum: id, sourceType: "LOCAL", indexingStatus } });

  it("one pipeline for the whole instance, stored once", async () => {
    const first = await runtime.getPipelineConfig();
    assert.deepEqual(await runtime.getPipelineConfig(), first);
    assert.deepEqual(await prisma.pipelineParameters.findMany({ select: { id: true } }), [{ id: 1 }]);
  });

  it("an embedding change is refused while another user's document is indexing or a bundle import runs, before Qdrant", async () => {
    const { parameters } = await runtime.getPipelineConfig();
    const changed = { ...parameters, embedding: { ...parameters.embedding, modelName: "another-model" } };

    // Qdrant is not reachable from the tests: reaching it would fail with another message.
    await createDocument("doc-indexing", "user-bob", "PROCESSING");
    await assert.rejects(runtime.updatePipelineParameters(changed), /1 document\(s\) en cours d'indexation/);
    await prisma.document.delete({ where: { id: "doc-indexing" } });

    const job = await prisma.bundleJob.create({ data: { userId: "user-carol", kind: "IMPORT", status: "RUNNING", parameters: {}, label: "import" } });
    await assert.rejects(runtime.updatePipelineParameters(changed), /import de documents est en cours/);
    await prisma.bundleJob.delete({ where: { id: job.id } });

    assert.equal((await runtime.getPipelineConfig()).parameters.embedding.modelName, parameters.embedding.modelName);
  });

  it("an embedding change waits for a document being enqueued in another transaction, then is refused", async () => {
    const { createPrismaClient } = await import("@/lib/prisma");
    const other = createPrismaClient(process.env.DATABASE_URL);
    await createDocument("doc-enqueued", "user-bob", "PROCESSED");
    const { parameters } = await runtime.getPipelineConfig();

    try {
      // The other transaction set the document PENDING and has not committed yet when the change is saved.
      let written!: () => void;
      let commit!: () => void;
      const isWritten = new Promise<void>((resolve) => (written = resolve));
      const enqueue = other.$transaction(async (tx) => {
        await tx.document.update({ where: { id: "doc-enqueued" }, data: { indexingStatus: "PENDING" } });
        written();
        await new Promise<void>((resolve) => (commit = resolve));
      });
      await isWritten;

      let settled = false;
      const saving = runtime.updatePipelineParameters({ ...parameters, embedding: { ...parameters.embedding, modelName: "another-model" } });
      saving.then(() => (settled = true), () => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(settled, false, "the save waits for the transaction under way");

      commit();
      await enqueue;
      await assert.rejects(saving, /1 document\(s\) en cours d'indexation/);
      assert.equal((await runtime.getPipelineConfig()).parameters.embedding.modelName, parameters.embedding.modelName);
    } finally {
      await prisma.document.delete({ where: { id: "doc-enqueued" } });
      await other.$disconnect();
    }
  });

  it("a reindex flag: one user's documents, or every user's with null", async () => {
    await createDocument("doc-alice", "user-alice", "PROCESSED");
    await createDocument("doc-bob", "user-bob", "PROCESSED");
    const status = async () => (await prisma.document.findMany({ orderBy: { id: "asc" } })).map((document) => document.indexingStatus);

    await documents.flagIndexedDocumentsForReindex("user-alice");
    assert.deepEqual(await status(), ["NEEDREINDEX", "PROCESSED"]);

    await documents.flagIndexedDocumentsForReindex(null);
    assert.deepEqual(await status(), ["NEEDREINDEX", "NEEDREINDEX"]);
  });

  it("stale vectors: the users with documents, none indexed nor indexing", async () => {
    // Alice: NEEDREINDEX and FAILED. Bob: one PROCESSED among them, of an outdated chunking (chunkedWith null): to
    // reindex (staleDocumentsWhere) but searchable meanwhile, his collection is kept. Carol: no document.
    await createDocument("doc-alice-failed", "user-alice", "FAILED");
    await createDocument("doc-bob-processed", "user-bob", "PROCESSED");

    assert.deepEqual(await collections.usersWithOnlyStaleVectors(), ["user-alice"]);
  });

  it("a vision model change leaves a user with only images searchable: outdated, not flagged, collection kept", async () => {
    const { currentChunking, staleDocumentsWhere } = await import("@/lib/queries/admin-indexing");
    const { chunkingSignature } = await import("@/lib/pipeline/parameters");
    const { parameters } = await runtime.getPipelineConfig();
    await prisma.user.create({ data: { id: "user-dave", name: "dave", email: "dave@example.com" } });
    await prisma.document.create({
      data: { id: "doc-dave-scan", userId: "user-dave", displayName: "scan.jpg", format: "JPEG", checksum: "scan", sourceType: "LOCAL", indexingStatus: "PROCESSED", chunkedWith: chunkingSignature(parameters, "JPEG") },
    });

    try {
      const saved = await runtime.updatePipelineParameters({ ...parameters, extraction: { ...parameters.extraction, vision: { providerId: "gone-provider", modelName: "claude-haiku-5-5" } } });

      assert.equal(saved.imagesToReindex, 1);
      assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: "doc-dave-scan" } })).indexingStatus, "PROCESSED");
      assert.equal((await collections.usersWithOnlyStaleVectors()).includes("user-dave"), false);
      const stale = await prisma.document.findMany({
        where: staleDocumentsWhere(currentChunking(saved.parameters, { providerType: "gone-provider", modelName: "claude-haiku-5-5" })),
        select: { id: true },
      });
      assert.ok(stale.some(({ id }) => id === "doc-dave-scan"));
    } finally {
      await runtime.updatePipelineParameters(parameters);
      await prisma.document.delete({ where: { id: "doc-dave-scan" } });
      await prisma.user.delete({ where: { id: "user-dave" } });
    }
  });

  /** Changes the embedding model with Qdrant mocked; `onDelete` runs at each collection deletion. */
  async function changeEmbedding(modelName: string, onDelete: (name: string, call: number) => Promise<void>) {
    const { qdrant } = await import("@/lib/qdrant/client");
    const deleted: string[] = [];
    mock.method(qdrant, "getAliases", async () => ({ aliases: [] }));
    mock.method(qdrant, "collectionExists", async () => ({ exists: true }));
    mock.method(qdrant, "deleteCollection", async (name: string) => {
      deleted.push(name);
      await onDelete(name, deleted.length);
      return true;
    });

    try {
      const { parameters } = await runtime.getPipelineConfig();
      const saved = await runtime.updatePipelineParameters({ ...parameters, embedding: { ...parameters.embedding, modelName } });
      return { deleted, collectionsLeft: saved.collectionsLeft };
    } finally {
      mock.restoreAll();
    }
  }

  it("an embedding change is saved even when a collection fails to go, the failure counted", async () => {
    await createDocument("doc-carol", "user-carol", "PROCESSED");

    const { deleted, collectionsLeft } = await changeEmbedding("another-model", async (_, call) => {
      if (call === 2) throw new Error("Qdrant timeout");
    });

    // Every collection tried, the failure did not stop the others, and is told to the admin.
    assert.equal(deleted.length, 3);
    assert.equal(collectionsLeft, 1);
    assert.equal((await runtime.getPipelineConfig()).parameters.embedding.modelName, "another-model");
    assert.equal(await prisma.document.count({ where: { indexingStatus: "PROCESSED" } }), 0);
    // The one left is deleted by dropStaleChunksCollections, before the reindexing or at the next start.
    assert.deepEqual((await collections.usersWithOnlyStaleVectors()).sort(), ["user-alice", "user-bob", "user-carol"]);
  });

  it("a collection whose user indexed a document meanwhile is not deleted", async () => {
    // While Qdrant deletes the first collection, the other users' documents get indexed with the new model.
    const { deleted, collectionsLeft } = await changeEmbedding("third-model", async (name, call) => {
      if (call === 1) {
        await prisma.document.updateMany({ where: { userId: { not: name.slice("chunks_".length) } }, data: { indexingStatus: "PROCESSED" } });
      }
    });

    assert.equal(deleted.length, 1);
    assert.equal(collectionsLeft, 0);
  });

  it("still a single pipeline row after every change", async () => {
    assert.deepEqual(await prisma.pipelineParameters.findMany({ select: { id: true } }), [{ id: 1 }]);
  });
});
