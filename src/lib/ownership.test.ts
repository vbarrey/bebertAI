import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { defaultDocumentListQuery } from "@/lib/documents/list-query";

// A database of its own, created by the migrations: set before the modules reading DATABASE_URL are loaded.
const directory = mkdtempSync(path.join(tmpdir(), "bebert-ownership-"));
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.DATABASE_URL = `file:${path.join(directory, "test.db").replaceAll("\\", "/")}`;
execSync("npx prisma migrate deploy", { env: process.env, stdio: "ignore" });

// Loaded in before(): the project compiles to CommonJS, without top-level await.
let prisma: typeof import("@/lib/prisma").prisma;
let conversations: typeof import("@/lib/queries/conversation");
let projects: typeof import("@/lib/queries/project");
let documents: typeof import("@/lib/queries/document");
let scope: typeof import("@/lib/rag/retrieval/document-scope");
let providers: typeof import("@/lib/queries/aiProvider");
let drive: typeof import("@/lib/google-drive/auth");
let encryption: typeof import("@/lib/encryption");
let documentMutations: typeof import("@/lib/mutations/document");

/** One user with a project, a conversation in it and one outside, a library document and a project document. */
async function seed(name: string) {
  const user = await prisma.user.create({ data: { id: `user-${name}`, name, email: `${name}@example.com` } });
  const project = await prisma.project.create({ data: { userId: user.id, name: "Nouveau projet", documentScope: "ALL" } });
  const document = (suffix: string, ownerProjectId: string | null = null) =>
    prisma.document.create({
      data: {
        userId: user.id, displayName: `${name}-${suffix}.txt`, format: "TXT", checksum: "same-file", sourceType: "LOCAL",
        indexingStatus: "PROCESSED", ownerProjectId,
      },
    });
  const library = await document("library");
  const owned = await prisma.document.create({
    data: {
      userId: user.id, displayName: `${name}-project.txt`, format: "TXT", checksum: `project-${name}`, sourceType: "LOCAL",
      indexingStatus: "PROCESSED", ownerProjectId: project.id,
    },
  });
  const inProject = await prisma.conversation.create({ data: { userId: user.id, projectId: project.id } });
  const outside = await prisma.conversation.create({ data: { userId: user.id } });
  await prisma.message.create({ data: { conversationId: outside.id, role: "USER", content: `question de ${name}` } });

  return { user, project, library, owned, inProject, outside };
}

describe("ownership: a user sees nothing of another user's", () => {
  let a: Awaited<ReturnType<typeof seed>>;
  let b: Awaited<ReturnType<typeof seed>>;

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    conversations = await import("@/lib/queries/conversation");
    projects = await import("@/lib/queries/project");
    documents = await import("@/lib/queries/document");
    scope = await import("@/lib/rag/retrieval/document-scope");
    providers = await import("@/lib/queries/aiProvider");
    drive = await import("@/lib/google-drive/auth");
    encryption = await import("@/lib/encryption");
    documentMutations = await import("@/lib/mutations/document");

    a = await seed("alice");
    b = await seed("bob");
  });

  after(async () => {
    await prisma.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  });

  it("same project name and same file for two users", () => {
    assert.equal(a.project.name, b.project.name);
    assert.equal(a.library.checksum, b.library.checksum);
  });

  it("sidebar and project list", async () => {
    const tree = await conversations.getSidebarTree(b.user.id);

    assert.deepEqual(tree.projects.map((project) => project.id), [b.project.id]);
    assert.deepEqual(tree.conversations.map((conversation) => conversation.id), [b.outside.id]);
    assert.deepEqual((await projects.getProjects(b.user.id)).map((project) => project.id), [b.project.id]);
    // The empty conversation in the project is left out.
    assert.deepEqual((await conversations.getRecentConversations(b.user.id)).map((conversation) => conversation.id), [b.outside.id]);
  });

  it("another user's project or conversation by id is not found", async () => {
    assert.equal(await projects.getProjectWithConversations(a.project.id, b.user.id), null);
    assert.equal(await conversations.getConversationWithMessages(a.outside.id, b.user.id), null);
    assert.equal((await conversations.getConversationWithMessages(b.outside.id, b.user.id))?.messages[0]?.content, "question de bob");
  });

  it("documents page and project documents", async () => {
    const page = await documents.getDocumentsPage(b.user.id, { ...defaultDocumentListQuery, offset: 0, limit: 50 });
    assert.deepEqual(page.documents.map((document) => document.id).sort(), [b.library.id, b.owned.id].sort());
    assert.equal(page.total, 2);
    assert.equal((await documents.getDocumentStats(b.user.id)).total, 2);
    assert.deepEqual((await documents.getDocumentStats(b.user.id)).ownerProjects.map((project) => project.id), [b.project.id]);

    // Asked for Alice's project, Bob gets none of Alice's documents (the page answers 404 anyway).
    const ofAlicesProject = await documents.getProjectDocuments(a.project.id, b.user.id);
    const alicesIds = [a.library.id, a.owned.id];
    assert.ok([...ofAlicesProject.owned, ...ofAlicesProject.selected, ...ofAlicesProject.library].every((document) => !alicesIds.includes(document.id)));

    // Bob's project can still select Bob's library, never Alice's.
    assert.deepEqual((await documents.getProjectDocuments(b.project.id, b.user.id)).library.map((document) => document.id), [b.library.id]);
  });

  it("the chat searches its owner's documents only", async () => {
    assert.deepEqual(await scope.getSearchableDocuments(b.outside.id), { only: [b.library.id] });
    // Every document of Bob's collection.
    assert.deepEqual(await scope.getSearchableDocuments(b.inProject.id), { except: [] });

    await prisma.project.update({ where: { id: b.project.id }, data: { documentScope: "SELECTION" } });
    assert.deepEqual(await scope.getSearchableDocuments(b.inProject.id), { only: [b.owned.id] });
    await prisma.project.update({ where: { id: b.project.id }, data: { documentScope: "ALL" } });

    assert.deepEqual(await scope.getSearchableDocuments("unknown"), { only: [] });
  });

  it("a large library is searched as the collection without the project documents", async () => {
    const { count } = await prisma.document.createMany({
      data: ["more-1", "more-2"].map((suffix) => ({
        userId: b.user.id, displayName: `${suffix}.txt`, format: "TXT", checksum: suffix, sourceType: "LOCAL" as const,
        indexingStatus: "PROCESSED" as const,
      })),
    });
    assert.equal(count, 2);

    try {
      // Only Bob's ids, and Alice's collection is another one: none of hers can be searched.
      assert.deepEqual(await scope.getSearchableDocuments(b.outside.id), { except: [b.owned.id] });

      await prisma.project.update({ where: { id: b.project.id }, data: { documentScope: "SELECTION" } });
      assert.deepEqual(await scope.getSearchableDocuments(b.inProject.id), { only: [b.owned.id] });
    } finally {
      await prisma.project.update({ where: { id: b.project.id }, data: { documentScope: "ALL" } });
      await prisma.document.deleteMany({ where: { userId: b.user.id, checksum: { in: ["more-1", "more-2"] } } });
    }
  });

  it("providers: the instance's, the same for every user, without configuration", async () => {
    const provider = await prisma.aIProvider.create({
      data: {
        type: "ANTHROPIC", source: "REMOTE", name: "Anthropic", configuration: { apiKey: "sk-ant-secret-key-1234" },
        models: {
          create: {
            name: "m", enabled: true,
            capabilities: { connectOrCreate: { where: { name: "GENERATION" }, create: { name: "GENERATION" } } },
          },
        },
      },
    });

    // The chat model selector takes no user: every user gets this same list.
    const offered = await providers.getEnableProvidersWithModels("GENERATION");
    assert.deepEqual(offered.map(({ id, configuration }) => ({ id, configuration })), [{ id: provider.id, configuration: null }]);
    assert.ok(!JSON.stringify(offered).includes("apiKey"));
    // A chat model is not offered to embed.
    assert.deepEqual(await providers.getEnableProvidersWithModels("EMBEDDING"), []);
  });

  it("pipeline provider: a model gone from the provider or disabled fails with a message saying so", async () => {
    const { getPipelineProvider } = await import("@/lib/pipeline/config");
    const provider = await prisma.aIProvider.findFirstOrThrow();
    await prisma.aIModel.create({ data: { providerId: provider.id, name: "off", enabled: false } });

    await assert.rejects(getPipelineProvider({ providerId: "...", modelName: "..." }, "génération"), /Pipeline non configuré/);
    await assert.rejects(getPipelineProvider({ providerId: provider.id, modelName: "gone" }, "génération"), /n'est plus proposé/);
    await assert.rejects(getPipelineProvider({ providerId: provider.id, modelName: "off" }, "génération"), /est désactivé/);
  });

  it("a reindex flag only touches the user's own documents", async () => {
    await documentMutations.flagIndexedDocumentsForReindex(b.user.id);

    assert.ok((await prisma.document.findMany({ where: { userId: b.user.id } })).every((document) => document.indexingStatus === "NEEDREINDEX"));
    assert.ok((await prisma.document.findMany({ where: { userId: a.user.id } })).every((document) => document.indexingStatus === "PROCESSED"));
  });

  it("Google Drive: each user's own connection and token", async () => {
    await prisma.googleDriveConnection.create({
      data: {
        userId: a.user.id, email: "alice@gmail.com", refreshToken: encryption.encryptToken("refresh-alice"),
        accessToken: encryption.encryptToken("access-alice"), expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    assert.equal((await drive.getGoogleDriveConnection(a.user.id))?.email, "alice@gmail.com");
    assert.equal(await drive.getGoogleDriveConnection(b.user.id), null);
    assert.equal(await drive.getGoogleDriveAccessToken(a.user.id), "access-alice");
    await assert.rejects(drive.getGoogleDriveAccessToken(b.user.id), drive.GoogleDriveAuthError);

    // Bob disconnecting leaves Alice's connection.
    await drive.disconnectGoogleDrive(b.user.id);
    assert.equal(await prisma.googleDriveConnection.count(), 1);
  });

  it("a project selection takes the user's own project and documents only", async () => {
    // Alice's document into Bob's project, and Bob's document into Alice's project: both ignored.
    await documentMutations.addToProjectSelection(b.user.id, b.project.id, [a.library.id]);
    await documentMutations.addToProjectSelection(b.user.id, a.project.id, [b.library.id]);
    assert.equal(await prisma.projectDocument.count(), 0);

    await documentMutations.addToProjectSelection(b.user.id, b.project.id, [b.library.id]);
    assert.deepEqual(await prisma.projectDocument.findMany({ select: { projectId: true, documentId: true } }), [
      { projectId: b.project.id, documentId: b.library.id },
    ]);
  });
});
