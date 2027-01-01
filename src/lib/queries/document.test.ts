import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { createTestDatabase } from "@/lib/test-database";

import { defaultDocumentListQuery, type DocumentListQuery } from "@/lib/documents/list-query";

// A database of its own (src/lib/test-database.ts): created before the modules reading DATABASE_URL are loaded.
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const database = createTestDatabase("documents-page");

let prisma: typeof import("@/lib/prisma").prisma;
let documents: typeof import("@/lib/queries/document");

const userId = "user-pages";
let projectId: string;
let archivesId: string;

async function names(query: Partial<DocumentListQuery> = {}, offset = 0, limit = 50) {
  const page = await documents.getDocumentsPage(userId, { ...defaultDocumentListQuery, ...query, offset, limit });
  return { names: page.documents.map((document) => document.displayName), total: page.total };
}

describe("documents page: sorted, filtered and sliced by the database", () => {
  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    documents = await import("@/lib/queries/document");

    await prisma.user.create({ data: { id: userId, name: "pages", email: "pages@example.com" } });
    await prisma.user.create({ data: { id: "someone-else", name: "other", email: "other@example.com" } });
    projectId = (await prisma.project.create({ data: { userId, name: "Projet", documentScope: "ALL" } })).id;
    // Lowercase: before "Projet" alphabetically, after it byte by byte.
    archivesId = (await prisma.project.create({ data: { userId, name: "archives", documentScope: "ALL" } })).id;
    // No document of its own: not offered by the filter.
    await prisma.project.create({ data: { userId, name: "Vide", documentScope: "ALL" } });

    const rows: [string, number | null, string | null, "PROCESSED" | "FAILED" | "UNPLANNED", "project" | "archives" | null][] = [
      ["beta.pdf", 300, "french", "PROCESSED", null],
      ["Alpha.txt", 100, null, "UNPLANNED", "archives"],
      ["zeta.docx", null, "english", "FAILED", "project"],
      ["Gamma 100%.txt", 200, "french", "PROCESSED", null],
      ["gamma_1.txt", 50, null, "PROCESSED", "project"],
    ];
    for (const [index, [displayName, fileSize, language, indexingStatus, owner]] of rows.entries()) {
      await prisma.document.create({
        data: {
          userId, displayName, fileSize, language, indexingStatus, format: displayName.split(".").pop()!.toUpperCase(),
          checksum: `c${index}`, sourceType: "LOCAL", ownerProjectId: owner === "project" ? projectId : owner === "archives" ? archivesId : null,
          createdAt: new Date(2026, 0, index + 1),
        },
      });
    }
    await prisma.document.create({
      data: { userId: "someone-else", displayName: "aaa.txt", format: "TXT", checksum: "x", sourceType: "LOCAL" },
    });
  });

  after(async () => {
    await prisma.$disconnect();
    await database.drop();
  });

  it("the newest first by default, the user's documents only", async () => {
    assert.deepEqual(await names(), {
      names: ["gamma_1.txt", "Gamma 100%.txt", "zeta.docx", "Alpha.txt", "beta.pdf"],
      total: 5,
    });
  });

  it("names sorted whatever their case", async () => {
    assert.deepEqual((await names({ sort: "displayName", order: "asc" })).names,
      ["Alpha.txt", "beta.pdf", "Gamma 100%.txt", "gamma_1.txt", "zeta.docx"]);
  });

  it("the empty values last, in both orders", async () => {
    assert.deepEqual((await names({ sort: "fileSize", order: "asc" })).names,
      ["gamma_1.txt", "Alpha.txt", "Gamma 100%.txt", "beta.pdf", "zeta.docx"]);
    assert.deepEqual((await names({ sort: "fileSize", order: "desc" })).names,
      ["beta.pdf", "Gamma 100%.txt", "Alpha.txt", "gamma_1.txt", "zeta.docx"]);
  });

  it("slices that follow one another, ties included", async () => {
    const all = (await names({ sort: "language", order: "asc" })).names;
    const slices = [...(await names({ sort: "language", order: "asc" }, 0, 2)).names,
      ...(await names({ sort: "language", order: "asc" }, 2, 2)).names,
      ...(await names({ sort: "language", order: "asc" }, 4, 2)).names];

    assert.deepEqual(slices, all);
    assert.equal((await names({}, 4, 2)).total, 5);
  });

  it("search: case-insensitive, % and _ taken as letters", async () => {
    assert.deepEqual((await names({ search: "GAMMA", sort: "displayName", order: "asc" })).names, ["Gamma 100%.txt", "gamma_1.txt"]);
    assert.deepEqual((await names({ search: "100%" })).names, ["Gamma 100%.txt"]);
    assert.deepEqual((await names({ search: "a_1" })).names, ["gamma_1.txt"]);
  });

  it("projects sorted alphabetically whatever their case, the library documents last in both orders", async () => {
    const asc = (await names({ sort: "project", order: "asc" })).names;
    assert.equal(asc[0], "Alpha.txt");
    assert.deepEqual(asc.slice(1, 3).sort(), ["gamma_1.txt", "zeta.docx"]);
    assert.deepEqual(asc.slice(3).sort(), ["Gamma 100%.txt", "beta.pdf"]);

    const desc = (await names({ sort: "project", order: "desc" })).names;
    assert.deepEqual(desc.slice(0, 2).sort(), ["gamma_1.txt", "zeta.docx"]);
    assert.equal(desc[2], "Alpha.txt");
    assert.deepEqual(desc.slice(3).sort(), ["Gamma 100%.txt", "beta.pdf"]);
  });

  it("status and location filters", async () => {
    assert.deepEqual(await names({ status: "PROCESSED", sort: "displayName", order: "asc" }), {
      names: ["beta.pdf", "Gamma 100%.txt", "gamma_1.txt"],
      total: 3,
    });
    assert.deepEqual((await names({ location: "LIBRARY", sort: "displayName", order: "asc" })).names,
      ["beta.pdf", "Gamma 100%.txt"]);
    assert.deepEqual((await names({ location: projectId, sort: "displayName", order: "asc" })).names, ["gamma_1.txt", "zeta.docx"]);
    assert.deepEqual((await names({ location: projectId, status: "FAILED" })).names, ["zeta.docx"]);
  });

  it("stats counted over every document of the user", async () => {
    const stats = await documents.getDocumentStats(userId);

    assert.deepEqual(stats.counts, { PROCESSED: 3, FAILED: 1, UNPLANNED: 1 });
    assert.equal(stats.total, 5);
    assert.deepEqual(stats.ownerProjects, [{ id: archivesId, name: "archives" }, { id: projectId, name: "Projet" }]);
  });

  // Last: its documents would change the counts above.
  it("knowledge source, folder, held removals and the documents being indexed", async () => {
    const source = await prisma.knowledgeSource.create({ data: { userId, name: "Archives", driveFolderId: "folder-archives" } });
    const add = (displayName: string, sourcePath: string, indexingStatus: "PENDING" | "PROCESSING" | "PROCESSED") =>
      prisma.document.create({
        data: { userId, displayName, format: "PDF", checksum: displayName, sourceType: "GOOGLE_DRIVE", sourceId: source.id, sourcePath, indexingStatus },
      });
    const gone = await add("rh8.pdf", "Archives/RH 8", "PENDING");
    await add("rh8-essais.pdf", "Archives/RH 8/Essais", "PROCESSING");
    await add("rh80.pdf", "Archives/RH 80", "PROCESSED");
    await prisma.knowledgeSource.update({ where: { id: source.id }, data: { pendingRemoval: { pending: [gone.id], kept: [] } } });

    const sorted = { sort: "displayName", order: "asc" } as const;
    assert.deepEqual((await names({ source: source.id, ...sorted })).names, ["rh8-essais.pdf", "rh8.pdf", "rh80.pdf"]);
    // The folder and its subfolders, not a folder whose name starts the same.
    assert.deepEqual((await names({ source: source.id, folder: "Archives/RH 8", ...sorted })).names, ["rh8-essais.pdf", "rh8.pdf"]);
    assert.deepEqual((await names({ source: source.id, pending: true })).names, ["rh8.pdf"]);
    assert.deepEqual((await names({ source: source.id, status: "ACTIVE", ...sorted })).names, ["rh8-essais.pdf", "rh8.pdf"]);
    // No attachment here: every document without a source was added by hand.
    assert.equal((await names({ source: "MANUAL" })).total, 5);
    assert.equal((await names({ source: "CONVERSATIONS" })).total, 0);
  });
});
