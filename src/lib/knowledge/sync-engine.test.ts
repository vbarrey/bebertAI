import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it, mock } from "node:test";

import { createTestDatabase } from "@/lib/test-database";

import type { DriveApi } from "./sync-engine";
import type { DriveItem, DriveTree } from "@/lib/google-drive/client";

// A database of its own (src/lib/test-database.ts): created before the modules reading DATABASE_URL are loaded.
const database = createTestDatabase("knowledge-sources");

// The indexing queue, faked: what the sync enqueues, without Redis.
const enqueued: string[] = [];
(globalThis as unknown as { indexingQueue: unknown }).indexingQueue = {
    add: async (_name: string, data: { indexingJobId: string }) => enqueued.push(data.indexingJobId),
};

let prisma: typeof import("@/lib/prisma").prisma;
let engine: typeof import("./sync-engine");
let client: typeof import("@/lib/google-drive/client");
let auth: typeof import("@/lib/google-drive/auth");

before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    engine = await import("./sync-engine");
    client = await import("@/lib/google-drive/client");
    auth = await import("@/lib/google-drive/auth");
    const { qdrant } = await import("@/lib/qdrant/client");
    mock.method(qdrant, "collectionExists", async () => ({ exists: false }));
});

after(async () => {
    await prisma.$disconnect();
    await database.drop();
});

function item(id: string, data: Partial<DriveItem> = {}): DriveItem {
    return {
        id,
        name: `${id}.pdf`,
        mimeType: "application/pdf",
        isFolder: false,
        format: "PDF",
        size: 10,
        checksum: `sum-${id}`,
        modifiedTime: "2027-01-01T00:00:00Z",
        parentId: "root",
        trashed: false,
        driveId: null,
        ...data,
    };
}

// A Drive of one folder "root" ("Archive") with a subfolder "sub" ("RH 8"), its files given by the test.
function fakeDrive(files: () => DriveItem[], overrides: Partial<DriveApi> = {}): DriveApi & { startTokens: number } {
    const drive: DriveApi & { startTokens: number } = {
        startTokens: 0,
        getItem: async (_userId: string, id: string) => item(id, { name: "Archive", isFolder: true, format: null, checksum: null, parentId: "my-drive" }),
        listTree: async (): Promise<DriveTree> => ({
            folders: [{ id: "root", parentId: null, path: "" }, { id: "sub", parentId: "root", path: "RH 8" }],
            files: files(),
        }),
        getStartPageToken: async (): Promise<string> => `start-${++drive.startTokens}`,
        listChanges: async () => ({ changes: [], nextPageToken: null, newStartPageToken: "same" }),
        checksum: async () => assert.fail("no download expected"),
        ...overrides,
    };
    return drive;
}

const USER = "alice";

beforeEach(async () => {
    enqueued.length = 0;
    await prisma.indexingJob.deleteMany();
    await prisma.document.deleteMany();
    await prisma.knowledgeSource.deleteMany();
    await prisma.googleDriveConnection.deleteMany();
    await prisma.user.upsert({ where: { id: USER }, create: { id: USER, name: USER, email: "alice@example.com" }, update: {} });
    await prisma.googleDriveConnection.create({
        data: { userId: USER, email: "alice@gmail.com", refreshToken: "x", accessToken: "x", expiresAt: new Date(Date.now() + 3_600_000) },
    });
});

function importedDocument(sourceRef: string, data: { checksum?: string; sourcePath?: string } = {}) {
    return prisma.document.create({
        data: {
            userId: USER,
            displayName: `${sourceRef}.pdf`,
            format: "PDF",
            checksum: data.checksum ?? `sum-${sourceRef}`,
            sourceType: "GOOGLE_DRIVE",
            sourceRef,
            sourcePath: data.sourcePath ?? "Archive/RH 8",
            indexingStatus: "PROCESSED",
        },
    });
}

describe("source creation", () => {
    it("attaches the documents already imported without indexing them, and indexes the new files", async () => {
        const imported = await importedDocument("old", { sourcePath: "Archive" });
        const drive = fakeDrive(() => [item("old", { parentId: "sub" }), item("new", { parentId: "sub" }), item("notes.xyz", { format: null })]);

        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        const report = await engine.runFullSync(source.id, {}, drive);

        assert.deepEqual(report, { added: 1, updated: 0, moved: 1, removed: 0, unchanged: 0, skipped: 0, errors: 0 });

        const attached = await prisma.document.findUniqueOrThrow({ where: { id: imported.id } });
        assert.equal(attached.sourceId, source.id);
        assert.equal(attached.sourcePath, "Archive/RH 8");
        assert.equal(attached.indexingStatus, "PROCESSED");
        assert.equal(await prisma.indexingJob.count({ where: { documentId: imported.id } }), 0);

        const created = await prisma.document.findFirstOrThrow({ where: { sourceRef: "new" } });
        assert.equal(created.sourceId, source.id);
        assert.equal(created.indexingStatus, "PENDING");
        assert.equal(created.driveAccountEmail, "alice@gmail.com");
        const jobs = await prisma.indexingJob.findMany({ where: { documentId: created.id } });
        assert.deepEqual(enqueued, jobs.map((job) => job.id));

        const stored = await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id }, include: { folders: true } });
        assert.deepEqual(stored.folders.map((folder) => folder.path).sort(), ["", "RH 8"]);
        assert.ok(stored.lastFullSyncAt);
        assert.equal(stored.syncingSince, null);
        assert.equal((await prisma.googleDriveConnection.findUniqueOrThrow({ where: { userId: USER } })).changesPageToken, "start-1");
    });

    it("only attaches in attachOnly mode", async () => {
        await importedDocument("old", { checksum: "stale" });
        const drive = fakeDrive(() => [item("old", { parentId: "sub" }), item("new", { parentId: "sub" })]);
        const source = await engine.createSource(USER, { folderId: "root" }, drive);

        const report = await engine.runFullSync(source.id, { attachOnly: true }, drive);

        assert.equal(report?.added, 1);
        assert.equal(report?.updated, 1);
        assert.equal(await prisma.document.count({ where: { sourceId: source.id } }), 1);
        assert.equal(await prisma.document.count(), 1);
        assert.equal((await prisma.document.findFirstOrThrow()).checksum, "stale");
        assert.deepEqual(enqueued, []);
    });

    it("refuses a folder already synced", async () => {
        const drive = fakeDrive(() => []);
        await engine.createSource(USER, { folderId: "root" }, drive);
        await assert.rejects(engine.createSource(USER, { folderId: "root" }, drive), { message: "Ce dossier est déjà synchronisé." });
    });
});

describe("safety stop", () => {
    it("holds the removals for the user, who can keep the documents", async () => {
        let files = Array.from({ length: 25 }, (_, n) => item(`f${n}`, { parentId: "sub" }));
        const drive = fakeDrive(() => files);
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);

        files = [];
        await engine.runFullSync(source.id, {}, drive);

        let stored = await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id } });
        assert.equal(stored.syncError, "Synchronisation arrêtée : 25 documents ont disparu (100 %)");
        assert.equal((stored.pendingRemoval as { pending: string[] }).pending.length, 25);
        assert.equal(await prisma.document.count({ where: { sourceId: source.id } }), 25);

        await engine.dismissPendingRemoval(USER, source.id);
        await engine.runFullSync(source.id, {}, drive);

        stored = await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id } });
        assert.equal(stored.syncError, null);
        assert.equal(await prisma.document.count({ where: { sourceId: source.id } }), 25);
    });

    it("removes the held documents once confirmed", async () => {
        let files = Array.from({ length: 20 }, (_, n) => item(`f${n}`, { parentId: "sub" }));
        const drive = fakeDrive(() => files);
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);
        files = [];
        await engine.runFullSync(source.id, {}, drive);

        assert.equal(await engine.confirmPendingRemoval(USER, source.id), 20);
        assert.equal(await prisma.document.count(), 0);
    });
});

describe("changes", () => {
    it("takes a new cursor and runs a full diff when the cursor expired", async () => {
        let files: DriveItem[] = [];
        const drive = fakeDrive(() => files, {
            listChanges: async () => {
                throw new client.GoogleDriveApiError(410, "Google Drive : 410 Invalid pageToken");
            },
        });
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);

        files = [item("while-away", { parentId: "root" })];
        await engine.runChanges(USER, drive);

        assert.equal((await prisma.googleDriveConnection.findUniqueOrThrow({ where: { userId: USER } })).changesPageToken, "start-2");
        assert.equal((await prisma.document.findFirstOrThrow({ where: { sourceRef: "while-away" } })).sourceId, source.id);
    });

    it("applies the changes of the files in a source and keeps the new cursor", async () => {
        const drive = fakeDrive(() => [item("kept", { parentId: "sub" }), item("deleted", { parentId: "sub" })], {
            listChanges: async () => ({
                changes: [
                    { fileId: "added", removed: false, item: item("added", { parentId: "sub" }) },
                    { fileId: "deleted", removed: true, item: null },
                    { fileId: "kept", removed: false, item: item("kept", { parentId: "root", name: "Renommé.pdf" }) },
                    { fileId: "outside", removed: false, item: item("outside", { parentId: "elsewhere" }) },
                ],
                nextPageToken: null,
                newStartPageToken: "cursor-2",
            }),
        });
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);

        await engine.runChanges(USER, drive);

        const documents = await prisma.document.findMany({ orderBy: { sourceRef: "asc" } });
        assert.deepEqual(documents.map((document) => [document.sourceRef, document.displayName, document.sourcePath]), [
            ["added", "added.pdf", "Archive/RH 8"],
            ["kept", "Renommé.pdf", "Archive"],
        ]);
        const stored = await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id } });
        assert.deepEqual(stored.lastSyncReport, { added: 1, updated: 0, moved: 1, removed: 1, unchanged: 0, skipped: 0, errors: 0 });
        assert.equal((await prisma.googleDriveConnection.findUniqueOrThrow({ where: { userId: USER } })).changesPageToken, "cursor-2");
    });

    it("asks to reconnect Google Drive when the connection no longer works", async () => {
        const drive = fakeDrive(() => [], {
            listChanges: async () => {
                throw new auth.GoogleDriveAuthError();
            },
        });
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);

        await engine.runChanges(USER, drive);

        const stored = await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id } });
        assert.equal(stored.syncError, "Reconnectez Google Drive");
        assert.equal(stored.syncingSince, null);
    });
});

describe("data safety", () => {
    it("moves, never deletes, files moved into a folder created in the same batch", async () => {
        let moved = false;
        const drive = fakeDrive(() => [item("doc", { parentId: moved ? "new-folder" : "sub" })], {
            listTree: async (): Promise<DriveTree> => ({
                folders: [
                    { id: "root", parentId: null, path: "" },
                    { id: "sub", parentId: "root", path: "RH 8" },
                    ...(moved ? [{ id: "new-folder", parentId: "sub", path: "RH 8/Nouveau" }] : []),
                ],
                files: [item("doc", { parentId: moved ? "new-folder" : "sub" })],
            }),
            listChanges: async () => ({
                changes: [
                    { fileId: "new-folder", removed: false, item: item("new-folder", { name: "Nouveau", isFolder: true, format: null, checksum: null, parentId: "sub" }) },
                    { fileId: "doc", removed: false, item: item("doc", { parentId: "new-folder" }) },
                ],
                nextPageToken: null,
                newStartPageToken: "cursor-2",
            }),
        });
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);
        const before = await prisma.document.findFirstOrThrow();
        enqueued.length = 0;

        moved = true;
        await engine.runChanges(USER, drive);

        const after = await prisma.document.findFirstOrThrow();
        assert.equal(after.id, before.id);
        assert.equal(after.sourcePath, "Archive/RH 8/Nouveau");
        assert.deepEqual(enqueued, []);
    });

    it("stops repeated small removal batches once they add up", async () => {
        const files = Array.from({ length: 60 }, (_, n) => item(`f${n}`, { parentId: "sub" }));
        let batch = 0;
        const drive = fakeDrive(() => files, {
            listChanges: async () => ({
                changes: Array.from({ length: 5 }, (_, n) => ({ fileId: `f${batch * 5 + n}`, removed: true, item: null })),
                nextPageToken: null,
                newStartPageToken: `cursor-${batch}`,
            }),
        });
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);

        for (batch = 0; batch < 4; batch++) await engine.runChanges(USER, drive);

        assert.equal(await prisma.document.count(), 45);
        const stored = await prisma.knowledgeSource.findUniqueOrThrow({ where: { id: source.id } });
        assert.equal((stored.pendingRemoval as { pending: string[] }).pending.length, 5);
        assert.match(stored.syncError ?? "", /^Synchronisation arrêtée/);
    });

    it("never lets a change remove a document the user kept or has to decide on", async () => {
        const files = Array.from({ length: 3 }, (_, n) => item(`f${n}`, { parentId: "sub" }));
        const drive = fakeDrive(() => files, {
            listChanges: async () => ({
                changes: files.map((file) => ({ fileId: file.id, removed: true, item: null })),
                nextPageToken: null,
                newStartPageToken: "cursor-2",
            }),
        });
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);
        const [kept, pending] = await prisma.document.findMany({ orderBy: { sourceRef: "asc" } });
        await prisma.knowledgeSource.update({ where: { id: source.id }, data: { pendingRemoval: { pending: [pending!.id], kept: [kept!.id] } } });

        await engine.runChanges(USER, drive);

        assert.deepEqual((await prisma.document.findMany({ orderBy: { sourceRef: "asc" } })).map((document) => document.id), [kept!.id, pending!.id]);
    });

    it("takes the kept documents of a removed nested source out of sync instead of giving them to the parent", async () => {
        const drive = fakeDrive(() => [item("kept", { parentId: "sub" }), item("other", { parentId: "sub" })]);
        const parent = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(parent.id, {}, drive);
        const child = await engine.createSource(USER, { folderId: "sub" }, {
            ...drive,
            getItem: async (_userId, id) => item(id, { name: "RH 8", isFolder: true, format: null, parentId: "root" }),
        });
        await prisma.document.updateMany({ data: { sourceId: child.id } });
        const kept = await prisma.document.findFirstOrThrow({ where: { sourceRef: "kept" } });
        await prisma.knowledgeSource.update({ where: { id: child.id }, data: { pendingRemoval: { pending: [], kept: [kept.id] } } });

        await engine.removeSource(USER, child.id, { keepDocuments: true });

        assert.equal((await prisma.document.findUniqueOrThrow({ where: { id: kept.id } })).sourceId, null);
        assert.equal((await prisma.document.findFirstOrThrow({ where: { sourceRef: "other" } })).sourceId, parent.id);
    });

    it("moves, never deletes, a file moved to a sibling source synced after its old one", async () => {
        let parentOfDoc = "a";
        const drive = fakeDrive(() => [], {
            getItem: async (_userId, id) => id === "doc"
                ? item("doc", { parentId: parentOfDoc })
                : item(id, { name: id.toUpperCase(), isFolder: true, format: null, checksum: null, parentId: "my-drive" }),
            listTree: async (_userId, rootId): Promise<DriveTree> => ({
                folders: [{ id: rootId, parentId: null, path: "" }],
                files: parentOfDoc === rootId ? [item("doc", { parentId: rootId })] : [],
            }),
        });
        const a = await engine.createSource(USER, { folderId: "a" }, drive);
        const b = await engine.createSource(USER, { folderId: "b" }, drive);
        await engine.runFullSync(a.id, {}, drive);
        await engine.runFullSync(b.id, {}, drive);
        const before = await prisma.document.findFirstOrThrow();

        // After a reconnection: no cursor, every source gets a full diff, A first.
        parentOfDoc = "b";
        await prisma.googleDriveConnection.update({ where: { userId: USER }, data: { changesPageToken: null } });
        await engine.runChanges(USER, drive);

        const after = await prisma.document.findFirstOrThrow();
        assert.equal(after.id, before.id);
        assert.equal(after.sourceId, b.id);
    });

    it("keeps the cursor when a full diff of the changes failed", async () => {
        let failing = false;
        const drive = fakeDrive(() => [], {
            listTree: async (): Promise<DriveTree> => {
                if (failing) throw new client.GoogleDriveApiError(500, "Google Drive : 500 Backend Error");
                return { folders: [{ id: "root", parentId: null, path: "" }], files: [] };
            },
            listChanges: async () => ({
                changes: [{ fileId: "x", removed: false, item: item("x", { isFolder: true, format: null, checksum: null, parentId: "root" }) }],
                nextPageToken: null,
                newStartPageToken: "cursor-2",
            }),
        });
        const source = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(source.id, {}, drive);

        failing = true;
        await engine.runChanges(USER, drive);

        assert.equal((await prisma.googleDriveConnection.findUniqueOrThrow({ where: { userId: USER } })).changesPageToken, "start-1");
    });

    it("treats only an expired page token as one", () => {
        assert.equal(client.isExpiredPageToken(new client.GoogleDriveApiError(410, "Google Drive : 410 Gone")), true);
        assert.equal(client.isExpiredPageToken(new client.GoogleDriveApiError(400, "Google Drive : 400 Invalid Value (pageToken)")), true);
        assert.equal(client.isExpiredPageToken(new client.GoogleDriveApiError(400, "Google Drive : 400 Invalid Value (fields)")), false);
    });
});

describe("source removal", () => {
    it("gives the documents to the source around it, else keeps or deletes them", async () => {
        const drive = fakeDrive(() => [item("doc", { parentId: "sub" })]);
        const parent = await engine.createSource(USER, { folderId: "root" }, drive);
        await engine.runFullSync(parent.id, {}, drive);
        const child = await engine.createSource(USER, { folderId: "sub" }, {
            ...drive,
            getItem: async (_userId, id) => item(id, { name: "RH 8", isFolder: true, format: null, parentId: "root" }),
        });
        await prisma.document.updateMany({ data: { sourceId: child.id } });

        assert.deepEqual(await engine.removeSource(USER, child.id, { keepDocuments: false }), { enclosingSourceId: parent.id });
        assert.equal((await prisma.document.findFirstOrThrow()).sourceId, parent.id);

        await engine.removeSource(USER, parent.id, { keepDocuments: true });
        assert.equal((await prisma.document.findFirstOrThrow()).sourceId, null);
    });
});
