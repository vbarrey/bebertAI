import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import Database from "better-sqlite3";

import { createTestDatabase } from "@/lib/test-database";

import { migrateSqliteToPostgres } from "./migrate-sqlite-to-postgres";

const database = createTestDatabase("sqlite-to-postgres");
const directory = mkdtempSync(path.join(tmpdir(), "bebert-sqlite-to-postgres-"));
const MIGRATIONS = path.join("prisma", "migrations-sqlite");

/** A SQLite database of the last SQLite version, its migrations recorded as Prisma does. */
function sqliteDatabase(name: string, skipLast = false) {
  const db = new Database(path.join(directory, name));
  db.exec(`CREATE TABLE "_prisma_migrations" ("migration_name" TEXT, "finished_at" DATETIME, "rolled_back_at" DATETIME)`);
  const migrations = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  for (const migration of skipLast ? migrations.slice(0, -1) : migrations) {
    db.exec(readFileSync(path.join(MIGRATIONS, migration, "migration.sql"), "utf8"));
    db.prepare(`INSERT INTO "_prisma_migrations" VALUES (?, '2026-12-30', NULL)`).run(migration);
  }
  return db;
}

describe("SQLite to PostgreSQL migration", () => {
  after(async () => {
    rmSync(directory, { recursive: true, force: true });
    await database.drop();
  });

  it("refuses a SQLite database that is not up to date, writing nothing", async () => {
    sqliteDatabase("old.db", true).close();
    await assert.rejects(migrateSqliteToPostgres(path.join(directory, "old.db"), database.url), /migrations manquantes : 20261230180000_document_source_path/);
  });

  it("copies every table with its ids, dates, booleans, enums, JSON, big integers and bytes, then refuses to run again", async () => {
    const db = sqliteDatabase("bebertai.db");
    const run = (sql: string, ...parameters: unknown[]) => db.prepare(sql).run(...parameters);

    // A default CURRENT_TIMESTAMP date (UTC, without zone) and the ISO ones Prisma writes.
    run(`INSERT INTO "User" ("id", "name", "email", "emailVerified", "role", "banned", "createdAt", "updatedAt") VALUES ('u1', 'Alice', 'alice@example.com', 1, 'admin', 0, '2026-10-24 15:38:56', '2026-12-30T11:54:08.458+00:00')`);
    run(`INSERT INTO "Account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt") VALUES ('a1', 'u1', 'credential', 'u1', 'hash', '2026-10-24T15:38:56.705+00:00', '2026-10-24T15:38:56.705+00:00')`);
    run(`INSERT INTO "RateLimit" ("id", "key", "count", "lastRequest") VALUES ('r1', 'k', 3, 1794780964447)`);
    run(`INSERT INTO "AIModelCapability" ("id", "name") VALUES ('c1', 'VISION')`);
    run(`INSERT INTO "AIProvider" ("id", "name", "type", "source", "configuration", "updatedAt") VALUES ('p1', 'Anthropic', 'ANTHROPIC', 'REMOTE', '{"apiKey":"chiffrée"}', '2026-12-30T11:54:08.458+00:00')`);
    run(`INSERT INTO "AIModel" ("id", "providerId", "name", "sizeBytes", "updatedAt") VALUES ('m1', 'p1', 'claude', 9007199254740993, '2026-12-30T11:54:08.458+00:00')`);
    run(`UPDATE "AIProvider" SET "defaultModelId" = 'm1'`);
    run(`INSERT INTO "_AIModelToAIModelCapability" ("A", "B") VALUES ('m1', 'c1')`);
    run(`INSERT INTO "Document" ("id", "userId", "displayName", "format", "checksum", "sourceType", "sourceRef", "indexingStatus", "createdAt", "updatedAt") VALUES ('d1', 'u1', 'Zèbre.pdf', 'PDF', 'x', 'GOOGLE_DRIVE', 'drive-1', 'PROCESSED', '2026-11-21T12:29:58.823+00:00', '2026-11-21T12:39:36.728+00:00')`);
    run(`INSERT INTO "Chunk" ("id", "documentId", "position", "text", "x") VALUES ('k1', 'd1', 0, 'Bonjour « monde »', 0.5)`);
    // NUL characters, which SQLite keeps and PostgreSQL refuses: a UTF-16 text read as UTF-8, and its excerpt in JSON.
    run(`INSERT INTO "Chunk" ("id", "documentId", "position", "text") VALUES ('k2', 'd1', 1, ?)`, "R\0a\0p\0p\0o\0r\0t\0 😀");
    run(`INSERT INTO "EmbeddingCache" ("key", "embedding") VALUES ('e1', ?)`, Buffer.from(new Float32Array([1, -2.5]).buffer));
    run(`INSERT INTO "Conversation" ("id", "userId", "updatedAt") VALUES ('v1', 'u1', '2026-12-30T11:54:08.458+00:00')`);
    run(`INSERT INTO "Message" ("id", "conversationId", "role", "content", "sources", "updatedAt") VALUES ('g1', 'v1', 'ASSISTANT', 'Réponse', '[{"documentId":"d1"}]', '2026-12-30T11:54:08.458+00:00')`);
    run(`INSERT INTO "Message" ("id", "conversationId", "role", "content", "sources", "updatedAt") VALUES ('g2', 'v1', 'ASSISTANT', ?, ?, '2026-12-30T11:54:08.458+00:00')`, "a\0b", JSON.stringify([{ text: "R\0a" }]));
    run(`INSERT INTO "BundleJob" ("id", "userId", "kind", "parameters", "label", "fileSize") VALUES ('b1', 'u1', 'EXPORT', '{}', 'export', 5000000000)`);
    db.close();

    const { counts, cleaned } = await migrateSqliteToPostgres(path.join(directory, "bebertai.db"), database.url);
    assert.equal(counts.Document, 1);
    assert.equal(counts._AIModelToAIModelCapability, 1);
    assert.deepEqual(cleaned, { Chunk: 1, Message: 1 });

    const { createPrismaClient } = await import("@/lib/prisma");
    const prisma = createPrismaClient(database.url);
    try {
      const user = await prisma.user.findUniqueOrThrow({ where: { id: "u1" }, include: { accounts: true } });
      assert.equal(user.emailVerified, true);
      assert.equal(user.banned, false);
      assert.equal(user.createdAt.toISOString(), "2026-10-24T15:38:56.000Z");
      assert.equal(user.updatedAt.toISOString(), "2026-12-30T11:54:08.458Z");
      assert.equal(user.accounts[0].password, "hash");

      assert.equal((await prisma.rateLimit.findUniqueOrThrow({ where: { id: "r1" } })).lastRequest, BigInt(1794780964447));
      const provider = await prisma.aIProvider.findUniqueOrThrow({ where: { id: "p1" }, include: { defaultModel: { include: { capabilities: true } } } });
      assert.deepEqual(provider.configuration, { apiKey: "chiffrée" });
      assert.equal(provider.defaultModel?.sizeBytes, BigInt("9007199254740993"));
      assert.deepEqual(provider.defaultModel?.capabilities.map((capability) => capability.name), ["VISION"]);

      const document = await prisma.document.findUniqueOrThrow({ where: { id: "d1" }, include: { chunks: { orderBy: { position: "asc" } } } });
      assert.equal(document.sourceType, "GOOGLE_DRIVE");
      assert.equal(document.indexedAt, null);
      assert.equal(document.updatedAt.toISOString(), "2026-11-21T12:39:36.728Z");
      assert.deepEqual(document.chunks.map(({ text, x, y }) => ({ text, x, y })), [
        { text: "Bonjour « monde »", x: 0.5, y: null },
        { text: "Rapport 😀", x: null, y: null },
      ]);

      const { embedding } = await prisma.embeddingCache.findUniqueOrThrow({ where: { key: "e1" } });
      assert.deepEqual([...new Float32Array(Uint8Array.from(embedding).buffer)], [1, -2.5]);
      assert.deepEqual((await prisma.message.findUniqueOrThrow({ where: { id: "g1" } })).sources, [{ documentId: "d1" }]);
      const withNul = await prisma.message.findUniqueOrThrow({ where: { id: "g2" } });
      assert.deepEqual({ content: withNul.content, sources: withNul.sources }, { content: "ab", sources: [{ text: "Ra" }] });
      assert.equal((await prisma.bundleJob.findUniqueOrThrow({ where: { id: "b1" } })).fileSize, BigInt(5000000000));
    } finally {
      await prisma.$disconnect();
    }

    await assert.rejects(migrateSqliteToPostgres(path.join(directory, "bebertai.db"), database.url), /Base PostgreSQL non vide \(table User\)/);
  });
});
