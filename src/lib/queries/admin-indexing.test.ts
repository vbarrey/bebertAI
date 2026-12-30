import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import type { IndexingStatus } from "@prisma/client";

// A database of its own, created by the migrations: set before the modules reading DATABASE_URL are loaded.
const directory = mkdtempSync(path.join(tmpdir(), "bebert-admin-indexing-"));
process.env.DATABASE_URL = `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`;
execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });

// Loaded in before(): the project compiles to CommonJS, without top-level await.
let prisma: typeof import("@/lib/prisma").prisma;
let queries: typeof import("@/lib/queries/admin-indexing");

async function seedDocument(userId: string, name: string, indexingStatus: IndexingStatus) {
  return prisma.document.create({
    data: { userId, displayName: name, format: "TXT", checksum: name, sourceType: "LOCAL", indexingStatus },
  });
}

describe("admin indexing overview: every user's documents and jobs", () => {
  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    queries = await import("@/lib/queries/admin-indexing");

    const alice = await prisma.user.create({ data: { id: "alice", name: "Alice", email: "alice@example.com" } });
    const bob = await prisma.user.create({ data: { id: "bob", name: "Bob", email: "bob@example.com" } });

    const aliceFailed = await seedDocument(alice.id, "alice-failed.txt", "FAILED");
    await seedDocument(alice.id, "alice-stale.txt", "NEEDREINDEX");
    await seedDocument(alice.id, "alice-done.txt", "PROCESSED");
    const bobDone = await seedDocument(bob.id, "bob-done.txt", "PROCESSED");
    await seedDocument(bob.id, "bob-cancelled.txt", "CANCELLED");
    await seedDocument(bob.id, "bob-stale.txt", "NEEDREINDEX");

    await prisma.indexingJob.create({
      data: { documentId: aliceFailed.id, status: "FAILED", errorMessage: "boom", createdAt: new Date("2026-12-01T10:00:00Z") },
    });
    await prisma.indexingJob.create({
      data: { documentId: bobDone.id, status: "COMPLETED", createdAt: new Date("2026-12-02T10:00:00Z") },
    });
  });

  after(async () => {
    await prisma.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  });

  it("counts the documents of both users, every status present", async () => {
    const { counts } = await queries.getIndexingOverview();

    assert.deepEqual(counts, { UNPLANNED: 0, PENDING: 0, PROCESSING: 0, PROCESSED: 2, FAILED: 1, CANCELLED: 1, NEEDREINDEX: 2 });
  });

  it("returns the jobs of both users with their owner, latest first", async () => {
    const { jobs } = await queries.getIndexingOverview();

    assert.deepEqual(
      jobs.map((job) => [job.user.email, job.document.displayName, job.status, job.errorMessage]),
      [
        ["bob@example.com", "bob-done.txt", "COMPLETED", null],
        ["alice@example.com", "alice-failed.txt", "FAILED", "boom"],
      ],
    );
    assert.deepEqual(jobs[1].user, { id: "alice", name: "Alice", email: "alice@example.com" });
    assert.equal(jobs[1].document.indexingStatus, "FAILED");
  });

  it("selects the documents to reindex and the failed ones, of every user", async () => {
    const names = async (where: typeof queries.STALE_DOCUMENTS_WHERE) =>
      (await prisma.document.findMany({ where, select: { displayName: true }, orderBy: { displayName: "asc" } })).map(
        (document) => document.displayName,
      );

    assert.deepEqual(await names(queries.STALE_DOCUMENTS_WHERE), ["alice-stale.txt", "bob-stale.txt"]);
    assert.deepEqual(await names(queries.FAILED_DOCUMENTS_WHERE), ["alice-failed.txt", "bob-cancelled.txt"]);
  });

  // Run last: they add documents and jobs.
  it("reindexes another user's document: PENDING with a QUEUED job, refused while being indexed", async () => {
    const document = await seedDocument("bob", "bob-retry.txt", "FAILED");
    const queuedIds: string[] = [];

    const result = await queries.reindexDocument(document.id, async (jobId) => queuedIds.push(jobId));

    assert.ok("indexingJobId" in result);
    assert.deepEqual(queuedIds, [result.indexingJobId]);
    assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: document.id } })).indexingStatus, "PENDING");
    assert.equal((await prisma.indexingJob.findUniqueOrThrow({ where: { id: result.indexingJobId } })).status, "QUEUED");

    assert.deepEqual(await queries.reindexDocument(document.id, async () => assert.fail("queued twice")), {
      error: "Le document est déjà en cours d'indexation.",
    });
  });

  it("queue out of reach: the document gets its status back and the job fails", async () => {
    const document = await seedDocument("alice", "alice-redis-down.txt", "NEEDREINDEX");

    const result = await queries.reindexDocument(document.id, async () => {
      throw new Error("Redis down");
    });

    assert.equal("unreachable" in result && result.unreachable, true);
    assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: document.id } })).indexingStatus, "NEEDREINDEX");
    const jobs = await prisma.indexingJob.findMany({ where: { documentId: document.id } });
    assert.deepEqual(jobs.map((job) => [job.status, job.errorMessage]), [["FAILED", "Mise en file d'indexation impossible."]]);
    assert.ok(jobs[0].finishedAt);
  });
});

// The overview crosses the per-user isolation: only the admins reach it, every page and action checks it itself.
describe("admin indexing: admins only", () => {
  it("every /admin page and layout starts with requireAdmin", () => {
    const files = readdirSync("src/app/(app)/admin", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx"));
    // The first statement of the default export's body, nothing awaited before it (the props type may hold braces).
    const startsWithCheck = /export default async function(?:(?!await)[\s\S])*?\)\s*\{\r?\n\s*await requireAdmin\(\);/;

    assert.ok(files.length >= 3);
    assert.deepEqual(files.filter((file) => !startsWithCheck.test(readFileSync(path.join("src/app/(app)/admin", file), "utf8"))), []);
  });

  it("every admin indexing action starts with requireAdmin", () => {
    const functions = readFileSync("src/lib/mutations/admin-indexing.ts", "utf8").split(/(?=export async function )/).slice(1);

    assert.equal(functions.length, 3);
    assert.deepEqual(functions.filter((fn) => !/^[^{]*\{\r?\n\s*await requireAdmin\(\);/.test(fn)), []);
  });
});
