import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { createTestDatabase } from "@/lib/test-database";

import type { ToolResult } from "@/lib/ai/tools";
import type { PipelineParameters } from "@/lib/pipeline/parameters";
import type { Excerpt } from "@/lib/rag/context";
import type { DocumentFilter } from "@/lib/rag/retrieval/document-scope";

// A database of its own (src/lib/test-database.ts): created before the modules reading DATABASE_URL are loaded.
const database = createTestDatabase("agent-tools");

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
    await database.drop();
  });

  it("offers six read-only tools with JSON schemas", () => {
    assert.deepEqual(tools.AGENT_TOOLS.map((tool) => tool.name), ["search", "list_documents", "read_document", "search_image", "get_block_spec", "validate_block", "view_file"]);
    for (const tool of tools.AGENT_TOOLS) assert.equal(tool.inputSchema.type, "object");
  });

  it("search searches the scope only, the project filter narrows it", async () => {
    searched = [];
    await run("search", { requete: "x" }, context(b.inProject.id, b.user.id));
    await run("search", { requete: "x", projet: "Projet" }, context(b.inProject.id, b.user.id));
    // Another project's own documents stay out of this conversation.
    await run("search", { requete: "x", projet: "Autre" }, context(b.inProject.id, b.user.id));
    await run("search", { requete: "x" }, context(b.outside.id, b.user.id));
    await run("search", { requete: "x", types: ["pdf"], depuis: "2025-01-01", jusqua: "2025-06-01" }, context(b.inProject.id, b.user.id));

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
    await run("search", { requete: "x", userId: b.user.id }, context(a.outside.id, b.user.id));
    assert.deepEqual(searched, [{ only: [] }]);
  });

  it("list_documents lists the scope with its filters", async () => {
    const listed = await run("list_documents", { tri: "nom" }, context(b.inProject.id, b.user.id));
    assert.match(listed.content, /bob-library/);
    assert.match(listed.content, /bob-owned \| format: TXT \| importé le 2026-03-01 \| projets: Projet/);
    assert.doesNotMatch(listed.content, /alice|other-owned/);

    const filtered = await run("list_documents", { nom: "owned", depuis: "2026-01-01" }, context(b.inProject.id, b.user.id));
    assert.doesNotMatch(filtered.content, /library/);
    assert.match(filtered.content, /^<documents>/);
  });

  it("read_document: a document out of scope is not found", async () => {
    for (const id of [a.library.id, b.otherOwned.id, "unknown"]) {
      const result = await run("read_document", { id }, context(b.inProject.id, b.user.id));
      assert.deepEqual([result.isError, result.content], [true, "Document introuvable."]);
    }
    // Owned by the project: out of the library conversation.
    assert.equal((await run("read_document", { id: b.owned.id }, context(b.outside.id, b.user.id))).isError, true);
  });

  it("read_document is bounded and numbers what it read", async () => {
    const sources = new tools.SourceRegistry();
    sources.add([{ documentId: "first-pass", text: "x" } as Excerpt]);
    const result = await run("read_document", { id: b.library.id, page: 2 }, context(b.outside.id, b.user.id), sources);

    assert.equal(result.isError, undefined);
    assert.match(result.content, /^<document extrait="2" id="[^"]+" nom="bob-library" pages="2-3">\nmot /);
    assert.match(result.content, /n'est pas affichée : relis à partir de la page 3/);
    assert.ok(sources.get(2)!.text.length <= tools.TOOL_RESULT_MAX_CHARS);
    assert.ok(result.content.length < tools.TOOL_RESULT_MAX_CHARS + 500);
    assert.equal(sources.sources()[1]!.pageNumber, 2);
  });

  it("read_document around an excerpt of another document is refused", async () => {
    const sources = new tools.SourceRegistry();
    sources.add([{ documentId: "other", chunkId: "c", text: "x" } as Excerpt]);
    const result = await run("read_document", { id: b.library.id, autourExtrait: 1 }, context(b.outside.id, b.user.id), sources);
    assert.equal(result.isError, true);
  });

  it("search keeps its output under TOOL_RESULT_MAX_CHARS, registering only what it sent", async () => {
    searched = [];
    const long = (n: number): Excerpt => ({
      documentId: b.library.id, documentName: "bob-library", chunkId: `c${n}`, chunkPage: 1, firstPage: 1, lastPage: 1,
      lastPosition: n, text: `${n} `.padEnd(10_000, "z"), score: 1,
    });
    found = [long(1), long(2), long(3), long(4)];
    const sources = new tools.SourceRegistry();
    const result = await run("search", { requete: "x" }, context(b.outside.id, b.user.id), sources);
    found = [];

    assert.equal(sources.excerpts.length, 2);
    assert.ok(result.content.length < tools.TOOL_RESULT_MAX_CHARS + 500);
    assert.equal((await run("search", { requete: "x".repeat(501) }, context(b.outside.id, b.user.id))).isError, true);
  });

  it("read_document around an excerpt of the document starts a little before it", async () => {
    const chunk = await prisma.chunk.findFirstOrThrow({ where: { documentId: b.library.id, position: 12 } });
    const sources = new tools.SourceRegistry();
    sources.add([{ documentId: b.library.id, chunkId: chunk.id, text: "x" } as Excerpt]);
    const result = await run("read_document", { id: b.library.id, autourExtrait: 1 }, context(b.outside.id, b.user.id), sources);

    assert.equal(result.isError, undefined);
    assert.match(result.content, /^<document[^>]*>\nmot (mot )+fin 10/);
  });

  it("invalid input or unknown tool is an error for the model, not an exception", async () => {
    const ctx = context(b.outside.id, b.user.id);
    assert.match((await run("search", {}, ctx)).content, /^Arguments invalides/);
    assert.equal((await run("list_documents", { limite: 500 }, ctx)).isError, true);
    assert.equal((await run("list_documents", { depuis: "hier" }, ctx)).isError, true);
    assert.equal((await run("supprimer", {}, ctx)).isError, true);
    assert.equal((await run("toString", {}, ctx)).isError, true);
    assert.equal((await run("search_image", { requete: "x", limite: 13 }, ctx)).isError, true);
  });

  it("validate_block answers ok or the errors of the block", async () => {
    const ctx = context(b.outside.id, b.user.id);
    assert.equal((await run("validate_block", { block: '{"type":"gallery","items":[{"documentId":"d1"}]}' }, ctx)).content, "ok");
    const invalid = await run("validate_block", { block: '{"type":"gallery","items":[],"url":"https://x"}' }, ctx);
    assert.match(invalid.content, /^Bloc invalide :\n- /);
    assert.match(invalid.content, /items : /);
    assert.match(invalid.content, /"url"/);
    assert.equal((await run("validate_block", { block: "{" }, ctx)).content, "Bloc invalide :\n- JSON invalide");
  });

  it("get_block_spec gives the schema and an example of a block", async () => {
    const ctx = context(b.outside.id, b.user.id);
    const spec = (await run("get_block_spec", { type: "chart" }, ctx)).content;
    assert.match(spec, /^Bloc chart, pour /);
    assert.match(spec, /Schéma JSON : \{/);
    assert.match(spec, /Exemple .*"type":"chart"/);
    assert.equal((await run("get_block_spec", { type: "video" }, ctx)).isError, true);
  });

  // Last: its image documents would change the filters expected above.
  it("search_image searches the user's shown images only, one per document, the best first", async () => {
    const image = (userId: string, name: string, data: Record<string, unknown> = {}) => prisma.document.create({
      data: {
        userId, displayName: name, format: "PNG", checksum: name, sourceType: "LOCAL", storagePath: `${name}.bin`,
        indexingStatus: "PROCESSED", ...data,
      },
    });
    const photo = await image(b.user.id, "bob-photo.png");
    const scan = await image(b.user.id, "bob-scan.jpg", { format: "JPEG", emptyContent: false });
    await image(b.user.id, "bob-blank.png", { emptyContent: true });
    const drive = await image(b.user.id, "bob-drive.png", { sourceType: "GOOGLE_DRIVE", storagePath: null, sourceRef: "drive-id" });
    await image(a.user.id, "alice-photo.png");

    const asked: Parameters<import("./tools").SearchDocuments>[0][] = [];
    const hit = (document: { id: string; displayName: string }, text: string, score: number): Excerpt => ({
      documentId: document.id, documentName: document.displayName, chunkId: text, chunkPage: null, firstPage: null,
      lastPage: null, lastPosition: 0, text, score,
    });
    const imageSearch: import("./tools").SearchDocuments = async (request) => {
      asked.push(request);
      return [hit(photo, "Un char dans la boue", 0.9), hit(scan, "Plan d'un char", 0.8), hit(photo, "Autre passage", 0.5)];
    };
    const ctx = (conversationId: string, userId: string) =>
      ({ conversationId, userId, parameters: { retrieval: { topK: 5 } } as PipelineParameters });
    const runImages = (input: Record<string, unknown>, c: ReturnType<typeof ctx>) =>
      tools.runTool({ id: "call", name: "search_image", input }, c, new tools.SourceRegistry(), imageSearch);

    const result = await runImages({ requete: "chars" }, ctx(b.outside.id, b.user.id));
    // PNG and JPEG of the scope only, local or in Drive: neither the empty image, nor the texts, nor Alice's.
    const filter = asked[0]!.documents as { only: string[] };
    assert.deepEqual(filter.only.toSorted(), [photo.id, scan.id, drive.id].toSorted());
    assert.equal(asked[0]!.parameters.retrieval.topK, 16);
    // One line per image, the best excerpt of each.
    assert.equal(result.content, [
      "<documents>",
      `id: ${photo.id} | nom: bob-photo.png | description: Un char dans la boue`,
      `id: ${scan.id} | nom: bob-scan.jpg | description: Plan d'un char`,
      "</documents>",
    ].join("\n"));

    const one = await runImages({ requete: "chars", limite: 1 }, ctx(b.outside.id, b.user.id));
    assert.doesNotMatch(one.content, /bob-scan/);

    // Another user's conversation: nothing searched.
    asked.length = 0;
    await runImages({ requete: "chars" }, ctx(a.outside.id, b.user.id));
    assert.deepEqual(asked[0]!.documents, { only: [] });
  });
});
