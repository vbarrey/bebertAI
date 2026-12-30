import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import type { ToolResult } from "@/lib/ai/tools";
import type { PipelineParameters } from "@/lib/pipeline/parameters";
import type { Excerpt } from "@/lib/rag/context";
import type { DocumentFilter } from "@/lib/rag/retrieval/document-scope";

// A database of its own, created by the migrations: set before the modules reading DATABASE_URL are loaded.
const directory = mkdtempSync(path.join(tmpdir(), "bebert-agent-tools-"));
process.env.DATABASE_URL = `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`;
execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });

let prisma: typeof import("@/lib/prisma").prisma;
let tools: typeof import("./tools");

/** One user with a library document, a project with its own document and a conversation in it, one outside. */
async function seed(name: string) {
  const user = await prisma.user.create({ data: { id: `user-${name}`, name, email: `${name}@example.com` } });
  const project = await prisma.project.create({ data: { userId: user.id, name: "Projet", documentScope: "ALL" } });
  const other = await prisma.project.create({ data: { userId: user.id, name: "Autre" } });
  const document = (suffix: string, ownerProjectId: string | null, format = "TXT", createdAt = new Date("2026-03-01")) =>
    prisma.document.create({
      data: {
        userId: user.id, displayName: `${name}-${suffix}`, format, checksum: `${name}-${suffix}`, sourceType: "LOCAL",
        indexingStatus: "PROCESSED", ownerProjectId, createdAt,
      },
    });
  const library = await document("library", null, "PDF", new Date("2025-06-01"));
  const owned = await document("owned", project.id);
  const otherOwned = await document("other-owned", other.id);
  const inProject = await prisma.conversation.create({ data: { userId: user.id, projectId: project.id } });
  const outside = await prisma.conversation.create({ data: { userId: user.id } });

  return { user, project, library, owned, otherOwned, inProject, outside };
}

describe("agent tools stay in the conversation scope", () => {
  let a: Awaited<ReturnType<typeof seed>>;
  let b: Awaited<ReturnType<typeof seed>>;
  // The documents each search was asked for, instead of Qdrant.
  let searched: DocumentFilter[];
  // What the next searches find.
  let found: Excerpt[] = [];
  const search: import("./tools").SearchDocuments = async ({ documents }) => {
    searched.push(documents);
    return found;
  };

  const context = (conversationId: string, userId: string) =>
    ({ conversationId, userId, parameters: {} as PipelineParameters });
  const run = (name: string, input: Record<string, unknown>, ctx: ReturnType<typeof context>, sources = new tools.SourceRegistry()): Promise<ToolResult> =>
    tools.runTool({ id: "call", name, input }, ctx, sources, search);

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    tools = await import("./tools");

    a = await seed("alice");
    b = await seed("bob");
    await prisma.chunk.createMany({
      data: Array.from({ length: 30 }, (_, position) => ({
        documentId: b.library.id, position, pageNumber: Math.floor(position / 10) + 1, text: `${"mot ".repeat(400)}fin ${position}`,
      })),
    });
  });

  after(async () => {
    await prisma.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  });

  it("offers three read-only tools with JSON schemas", () => {
    assert.deepEqual(tools.AGENT_TOOLS.map((tool) => tool.name), ["rechercher", "lister_documents", "lire_document"]);
    for (const tool of tools.AGENT_TOOLS) assert.equal(tool.inputSchema.type, "object");
  });

  it("rechercher searches the scope only, the project filter narrows it", async () => {
    searched = [];
    await run("rechercher", { requete: "x" }, context(b.inProject.id, b.user.id));
    await run("rechercher", { requete: "x", projet: "Projet" }, context(b.inProject.id, b.user.id));
    // Another project's own documents stay out of this conversation.
    await run("rechercher", { requete: "x", projet: "Autre" }, context(b.inProject.id, b.user.id));
    await run("rechercher", { requete: "x" }, context(b.outside.id, b.user.id));
    await run("rechercher", { requete: "x", types: ["pdf"], depuis: "2025-01-01", jusqua: "2025-06-01" }, context(b.inProject.id, b.user.id));

    assert.deepEqual(searched, [
      // Most of Bob's documents: all of his collection but the other project's own document.
      { except: [b.otherOwned.id] },
      { only: [b.owned.id] },
      { only: [] },
      { only: [b.library.id] },
      { only: [b.library.id] },
    ]);
  });

  it("the user comes from the server: another user's conversation searches nothing", async () => {
    searched = [];
    await run("rechercher", { requete: "x", userId: b.user.id }, context(a.outside.id, b.user.id));
    assert.deepEqual(searched, [{ only: [] }]);
  });

  it("lister_documents lists the scope with its filters", async () => {
    const listed = await run("lister_documents", { tri: "nom" }, context(b.inProject.id, b.user.id));
    assert.match(listed.content, /bob-library/);
    assert.match(listed.content, /bob-owned \| format: TXT \| importé le 2026-03-01 \| projets: Projet/);
    assert.doesNotMatch(listed.content, /alice|other-owned/);

    const filtered = await run("lister_documents", { nom: "owned", depuis: "2026-01-01" }, context(b.inProject.id, b.user.id));
    assert.doesNotMatch(filtered.content, /library/);
    assert.match(filtered.content, /^<documents>/);
  });

  it("lire_document: a document out of scope is not found", async () => {
    for (const id of [a.library.id, b.otherOwned.id, "unknown"]) {
      const result = await run("lire_document", { id }, context(b.inProject.id, b.user.id));
      assert.deepEqual([result.isError, result.content], [true, "Document introuvable."]);
    }
    // Owned by the project: out of the library conversation.
    assert.equal((await run("lire_document", { id: b.owned.id }, context(b.outside.id, b.user.id))).isError, true);
  });

  it("lire_document is bounded and numbers what it read", async () => {
    const sources = new tools.SourceRegistry();
    sources.add([{ documentId: "first-pass", text: "x" } as Excerpt]);
    const result = await run("lire_document", { id: b.library.id, page: 2 }, context(b.outside.id, b.user.id), sources);

    assert.equal(result.isError, undefined);
    assert.match(result.content, /^<document extrait="2" id="[^"]+" nom="bob-library" pages="2-3">\nmot /);
    assert.match(result.content, /n'est pas affichée : relis à partir de la page 3/);
    assert.ok(sources.get(2)!.text.length <= tools.TOOL_RESULT_MAX_CHARS);
    assert.ok(result.content.length < tools.TOOL_RESULT_MAX_CHARS + 500);
    assert.equal(sources.sources()[1]!.pageNumber, 2);
  });

  it("lire_document around an excerpt of another document is refused", async () => {
    const sources = new tools.SourceRegistry();
    sources.add([{ documentId: "other", chunkId: "c", text: "x" } as Excerpt]);
    const result = await run("lire_document", { id: b.library.id, autourExtrait: 1 }, context(b.outside.id, b.user.id), sources);
    assert.equal(result.isError, true);
  });

  it("rechercher keeps its output under TOOL_RESULT_MAX_CHARS, registering only what it sent", async () => {
    searched = [];
    const long = (n: number): Excerpt => ({
      documentId: b.library.id, documentName: "bob-library", chunkId: `c${n}`, chunkPage: 1, firstPage: 1, lastPage: 1,
      lastPosition: n, text: `${n} `.padEnd(10_000, "z"), score: 1,
    });
    found = [long(1), long(2), long(3), long(4)];
    const sources = new tools.SourceRegistry();
    const result = await run("rechercher", { requete: "x" }, context(b.outside.id, b.user.id), sources);
    found = [];

    assert.equal(sources.excerpts.length, 2);
    assert.ok(result.content.length < tools.TOOL_RESULT_MAX_CHARS + 500);
    assert.equal((await run("rechercher", { requete: "x".repeat(501) }, context(b.outside.id, b.user.id))).isError, true);
  });

  it("lire_document around an excerpt of the document starts a little before it", async () => {
    const chunk = await prisma.chunk.findFirstOrThrow({ where: { documentId: b.library.id, position: 12 } });
    const sources = new tools.SourceRegistry();
    sources.add([{ documentId: b.library.id, chunkId: chunk.id, text: "x" } as Excerpt]);
    const result = await run("lire_document", { id: b.library.id, autourExtrait: 1 }, context(b.outside.id, b.user.id), sources);

    assert.equal(result.isError, undefined);
    assert.match(result.content, /^<document[^>]*>\nmot (mot )+fin 10/);
  });

  it("invalid input or unknown tool is an error for the model, not an exception", async () => {
    const ctx = context(b.outside.id, b.user.id);
    assert.match((await run("rechercher", {}, ctx)).content, /^Arguments invalides/);
    assert.equal((await run("lister_documents", { limite: 500 }, ctx)).isError, true);
    assert.equal((await run("lister_documents", { depuis: "hier" }, ctx)).isError, true);
    assert.equal((await run("supprimer", {}, ctx)).isError, true);
    assert.equal((await run("toString", {}, ctx)).isError, true);
  });
});
