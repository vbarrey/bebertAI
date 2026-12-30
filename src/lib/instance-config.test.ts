import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";

// A database of its own, created by the migrations: set before the modules reading DATABASE_URL are loaded.
const directory = mkdtempSync(path.join(tmpdir(), "bebert-instance-config-"));
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.DATABASE_URL = `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`;
execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });

// better-sqlite3 ships no types: the little used here.
type Database = {
  exec(sql: string): void;
  prepare(sql: string): { all(...parameters: unknown[]): Record<string, unknown>[] };
  close(): void;
};
const Database = createRequire(__filename)("better-sqlite3") as new (file: string) => Database;

const MIGRATIONS = path.join("prisma", "migrations");
const INSTANCE_CONFIG = "20261230120000_instance_config";
const migrationSql = (name: string) => readFileSync(path.join(MIGRATIONS, name, "migration.sql"), "utf8");

/** A database at the state just before the instance configuration, as production is. */
function databaseBeforeInstanceConfig(name: string): Database {
  const db = new Database(path.join(directory, name));
  const migrations = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name < INSTANCE_CONFIG)
    .map((entry) => entry.name)
    .sort();
  for (const migration of migrations) db.exec(migrationSql(migration));
  return db;
}

const NOW = "2026-12-30T12:00:00.000Z";
const sql = (value: string | null) => (value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`);

function insertUser(db: Database, id: string, role: string, createdAt: string) {
  db.exec(`INSERT INTO "User" ("id", "name", "email", "role", "createdAt", "updatedAt")
    VALUES (${sql(id)}, ${sql(id)}, ${sql(`${id}@example.com`)}, ${sql(role)}, ${sql(createdAt)}, ${sql(NOW)});`);
}

function insertProvider(db: Database, id: string, userId: string, type: string, models: string[]) {
  db.exec(`INSERT INTO "AIProvider" ("id", "userId", "name", "type", "source", "configuration", "updatedAt", "defaultModelId")
    VALUES (${sql(id)}, ${sql(userId)}, ${sql(id)}, ${sql(type)}, 'REMOTE', '{}', ${sql(NOW)}, NULL);`);
  for (const model of models) {
    db.exec(`INSERT INTO "AIModel" ("id", "providerId", "name", "updatedAt") VALUES (${sql(model)}, ${sql(id)}, ${sql(model)}, ${sql(NOW)});`);
    db.exec(`INSERT INTO "_AIModelToAIModelCapability" ("A", "B") VALUES (${sql(model)}, 'capability-generation');`);
  }
  db.exec(`UPDATE "AIProvider" SET "defaultModelId" = ${sql(models[0])} WHERE "id" = ${sql(id)};`);
}

/** The stored JSON of a pipeline: only what the migration compares, written by JSON.stringify like the app does. */
function pipeline(embedding: { providerId: string; modelName: string }, generation: { providerId: string; modelName: string }) {
  return JSON.stringify({
    extraction: { ocrEnabled: false, ocrMinCharsPerPage: 50, ocrLanguages: ["fra", "eng"] },
    chunking: { chunkSize: 300, chunkOverlap: 50 },
    embedding: { ...embedding, sparse: { k: 1.2, b: 0.75, asciiFolding: true } },
    generation,
  });
}

function insertPipeline(db: Database, userId: string, parameters: string) {
  db.exec(`INSERT INTO "PipelineParameters" ("userId", "parameters", "updatedAt") VALUES (${sql(userId)}, ${sql(parameters)}, ${sql(NOW)});`);
}

function insertDocument(db: Database, id: string, userId: string, indexingStatus: string) {
  db.exec(`INSERT INTO "Document" ("id", "userId", "displayName", "format", "checksum", "sourceType", "updatedAt", "indexingStatus")
    VALUES (${sql(id)}, ${sql(userId)}, ${sql(id)}, 'TXT', ${sql(id)}, 'LOCAL', ${sql(NOW)}, ${sql(indexingStatus)});`);
}

function insertConversation(db: Database, id: string, userId: string, modelId: string | null) {
  db.exec(`INSERT INTO "Conversation" ("id", "userId", "updatedAt", "modelId") VALUES (${sql(id)}, ${sql(userId)}, ${sql(NOW)}, ${sql(modelId)});`);
}

const column = (db: Database, query: string) => db.prepare(query).all().map((row) => Object.values(row)[0]);

describe("instance config migration", () => {
  it("keeps the oldest admin's providers and pipeline, moves the others' conversations, flags the stale documents", () => {
    const db = databaseBeforeInstanceConfig("migration.db");
    db.exec(`INSERT INTO "AIModelCapability" ("id", "name") VALUES ('capability-generation', 'GENERATION');`);

    insertUser(db, "admin-old", "admin", "2026-01-01T00:00:00.000Z");
    insertUser(db, "user", "user", "2026-02-01T00:00:00.000Z");
    insertUser(db, "admin-new", "admin", "2026-03-01T00:00:00.000Z");

    insertProvider(db, "provider-admin-old", "admin-old", "DEEPINFRA", ["model-admin-old-chat", "model-admin-old-embed"]);
    // Same type and model as the admin's, from another account: the same vectors.
    insertProvider(db, "provider-user", "user", "DEEPINFRA", ["model-user-chat", "model-user-embed"]);
    insertProvider(db, "provider-admin-new", "admin-new", "VOYAGE", ["model-admin-new-chat", "model-admin-new-embed"]);

    const adminParameters = pipeline(
      { providerId: "provider-admin-old", modelName: "Qwen/Qwen3-Embedding-4B" },
      { providerId: "provider-admin-old", modelName: "model-admin-old-chat" },
    );
    insertPipeline(db, "admin-old", adminParameters);
    insertPipeline(db, "user", pipeline(
      { providerId: "provider-user", modelName: "Qwen/Qwen3-Embedding-4B" },
      { providerId: "provider-user", modelName: "model-user-chat" },
    ));
    insertPipeline(db, "admin-new", pipeline(
      { providerId: "provider-admin-new", modelName: "voyage-3.5" },
      { providerId: "provider-admin-new", modelName: "model-admin-new-chat" },
    ));

    insertDocument(db, "doc-admin-old", "admin-old", "PROCESSED");
    insertDocument(db, "doc-user", "user", "PROCESSED");
    insertDocument(db, "doc-user-failed", "user", "FAILED");
    insertDocument(db, "doc-admin-new", "admin-new", "PROCESSED");
    insertDocument(db, "doc-admin-new-failed", "admin-new", "FAILED");

    insertConversation(db, "conversation-admin-old", "admin-old", "model-admin-old-chat");
    insertConversation(db, "conversation-user", "user", "model-user-chat");
    insertConversation(db, "conversation-admin-new", "admin-new", "model-admin-new-chat");
    insertConversation(db, "conversation-default", "user", null);

    db.exec(migrationSql(INSTANCE_CONFIG));

    assert.deepEqual(db.prepare(`SELECT "id", "parameters" FROM "PipelineParameters"`).all(), [{ id: 1, parameters: adminParameters }]);
    assert.deepEqual(column(db, `SELECT "id" FROM "AIProvider"`), ["provider-admin-old"]);
    assert.deepEqual(column(db, `SELECT "id" FROM "AIModel" ORDER BY "id"`), ["model-admin-old-chat", "model-admin-old-embed"]);
    assert.deepEqual(column(db, `SELECT "A" FROM "_AIModelToAIModelCapability" ORDER BY "A"`), ["model-admin-old-chat", "model-admin-old-embed"]);

    assert.deepEqual(db.prepare(`SELECT "id", "modelId" FROM "Conversation" ORDER BY "id"`).all(), [
      { id: "conversation-admin-new", modelId: "model-admin-old-chat" },
      { id: "conversation-admin-old", modelId: "model-admin-old-chat" },
      { id: "conversation-default", modelId: null },
      { id: "conversation-user", modelId: "model-admin-old-chat" },
    ]);

    assert.deepEqual(db.prepare(`SELECT "id", "indexingStatus" FROM "Document" ORDER BY "id"`).all(), [
      { id: "doc-admin-new", indexingStatus: "NEEDREINDEX" },
      { id: "doc-admin-new-failed", indexingStatus: "FAILED" },
      { id: "doc-admin-old", indexingStatus: "PROCESSED" },
      { id: "doc-user", indexingStatus: "PROCESSED" },
      { id: "doc-user-failed", indexingStatus: "FAILED" },
    ]);

    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
  });

  it("without admin: no provider and no pipeline left, the conversations on the default model", () => {
    const db = databaseBeforeInstanceConfig("migration-without-admin.db");
    db.exec(`INSERT INTO "AIModelCapability" ("id", "name") VALUES ('capability-generation', 'GENERATION');`);
    insertUser(db, "user", "user", "2026-02-01T00:00:00.000Z");
    insertProvider(db, "provider-user", "user", "DEEPINFRA", ["model-user-chat"]);
    insertPipeline(db, "user", pipeline(
      { providerId: "provider-user", modelName: "Qwen/Qwen3-Embedding-4B" },
      { providerId: "provider-user", modelName: "model-user-chat" },
    ));
    insertDocument(db, "doc-user", "user", "PROCESSED");
    insertConversation(db, "conversation-user", "user", "model-user-chat");

    db.exec(migrationSql(INSTANCE_CONFIG));

    assert.deepEqual(column(db, `SELECT count(*) FROM "AIProvider"`), [0]);
    assert.deepEqual(column(db, `SELECT count(*) FROM "AIModel"`), [0]);
    assert.deepEqual(column(db, `SELECT count(*) FROM "PipelineParameters"`), [0]);
    assert.deepEqual(column(db, `SELECT "modelId" FROM "Conversation"`), [null]);
    assert.deepEqual(column(db, `SELECT "indexingStatus" FROM "Document"`), ["NEEDREINDEX"]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
  });
});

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
    rmSync(directory, { recursive: true, force: true });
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
