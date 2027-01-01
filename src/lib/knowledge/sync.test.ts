import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { DriveItem } from "@/lib/google-drive/client";

import {
    buildChangeIndex,
    documentSourcePath,
    enclosingSourceId,
    exceedsSafetyLimit,
    ownedFolderIds,
    owningEntry,
    planChangedFiles,
    planFullSync,
    recentRemovals,
    routeChanges,
    type FolderEntry,
    type SyncDocument,
} from "./sync";

const T = "2027-01-01T00:00:00Z";

function item(id: string, data: Partial<DriveItem> = {}): DriveItem {
    return {
        id,
        name: `${id}.pdf`,
        mimeType: "application/pdf",
        isFolder: false,
        format: "PDF",
        size: 10,
        checksum: `sum-${id}`,
        modifiedTime: T,
        parentId: "root",
        trashed: false,
        driveId: null,
        ...data,
    };
}

function folder(id: string, parentId: string, name = id): DriveItem {
    return item(id, { name, parentId, isFolder: true, format: null, checksum: null, mimeType: "application/vnd.google-apps.folder" });
}

function document(id: string, data: Partial<SyncDocument> = {}): SyncDocument {
    return { id, sourceId: "S", sourceRef: id, checksum: `sum-${id}`, displayName: `${id}.pdf`, sourcePath: "Archive", ...data };
}

const file = (id: string, data: Partial<DriveItem> = {}, sourcePath: string | null = "Archive") => ({ ...item(id, data), sourcePath });

describe("full diff", () => {
    it("creates the new files, reindexes the changed ones, renames the moved ones, removes the gone ones", () => {
        const plan = planFullSync({
            sourceId: "S",
            files: [
                file("same"),
                file("new"),
                file("changed", { checksum: "sum-changed-v2", size: 20 }),
                file("renamed", { name: "Rapport.pdf" }),
                file("moved", {}, "Archive/RH 8"),
            ],
            treeFileIds: new Set(["same", "new", "changed", "renamed", "moved"]),
            documents: [document("same"), document("changed"), document("renamed"), document("moved"), document("gone"), document("trashed")],
            kept: new Set(),
        });

        assert.deepEqual(plan.create.map((created) => created.id), ["new"]);
        assert.deepEqual(plan.update, [
            { documentId: "changed", sourceId: "S", displayName: "changed.pdf", sourcePath: "Archive", content: { checksum: "sum-changed-v2", fileSize: 20 }, modifiedTime: T },
            { documentId: "renamed", sourceId: "S", displayName: "Rapport.pdf", sourcePath: "Archive", content: null, modifiedTime: T },
            { documentId: "moved", sourceId: "S", displayName: "moved.pdf", sourcePath: "Archive/RH 8", content: null, modifiedTime: T },
        ]);
        assert.deepEqual(plan.remove, ["gone", "trashed"]);
        assert.deepEqual(plan.report, { added: 1, updated: 1, moved: 2, removed: 2, unchanged: 1, skipped: 0, errors: 0 });
    });

    it("never duplicates a content already in the base, nor two identical files of the tree", () => {
        const plan = planFullSync({
            sourceId: "S",
            files: [file("copy", { checksum: "sum-manual" }), file("twin-a", { checksum: "twin" }), file("twin-b", { checksum: "twin" })],
            treeFileIds: new Set(["copy", "twin-a", "twin-b"]),
            documents: [document("manual", { sourceId: null, sourceRef: null })],
            kept: new Set(),
        });

        assert.deepEqual(plan.create.map((created) => created.id), ["twin-a"]);
        assert.equal(plan.report.skipped, 2);
    });

    it("attaches a document already imported from the file without reading it again", () => {
        const plan = planFullSync({
            sourceId: "S",
            files: [file("imported")],
            treeFileIds: new Set(["imported"]),
            documents: [document("imported", { sourceId: null })],
            kept: new Set(),
        });

        assert.deepEqual(plan.update, [{ documentId: "imported", sourceId: "S", displayName: "imported.pdf", sourcePath: "Archive", content: null, modifiedTime: T }]);
        assert.equal(plan.create.length, 0);
        assert.equal(plan.report.unchanged, 1);
    });

    it("keeps the documents the user chose to keep, and those of files still in a nested source's tree", () => {
        const plan = planFullSync({
            sourceId: "S",
            files: [],
            treeFileIds: new Set(["in-child"]),
            documents: [document("kept"), document("in-child")],
            kept: new Set(["kept"]),
        });

        assert.deepEqual(plan.remove, []);
    });

    it("computes the same sourcePath as a Drive import of the folder", () => {
        assert.equal(documentSourcePath("Documents WW2", "RH 8/2622", "scan.pdf"), "Documents WW2/RH 8/2622");
        assert.equal(documentSourcePath("Documents WW2", "", "scan.pdf"), "Documents WW2");
    });
});

describe("safety stop", () => {
    it("holds the removals over 10 % of the source, from 20 documents", () => {
        assert.equal(exceedsSafetyLimit(19, 20), false);
        assert.equal(exceedsSafetyLimit(20, 100), true);
        assert.equal(exceedsSafetyLimit(20, 200), false);
        assert.equal(exceedsSafetyLimit(21, 200), true);
        assert.equal(exceedsSafetyLimit(5, 5), false);
    });

    it("counts the removals of the last 24 hours with the new ones", () => {
        // 60 documents lose 5 a minute: the fourth batch makes 20 of the 60 there were.
        assert.equal(exceedsSafetyLimit(5, 50, 10), false);
        assert.equal(exceedsSafetyLimit(5, 45, 15), true);
        assert.equal(exceedsSafetyLimit(0, 45, 15), false);
    });

    it("forgets the removals older than 24 hours", () => {
        const now = new Date("2027-01-02T12:00:00Z");
        assert.equal(recentRemovals({ removalWindowStart: new Date("2027-01-02T00:00:00Z"), removalWindowCount: 7 }, now), 7);
        assert.equal(recentRemovals({ removalWindowStart: new Date("2027-01-01T11:00:00Z"), removalWindowCount: 7 }, now), 0);
        assert.equal(recentRemovals({ removalWindowStart: null, removalWindowCount: 0 }, now), 0);
    });
});

// Parent source P (root "p"), child source C (root "c", folder "p/Archive/c"), c holds "c1".
const entries: FolderEntry[] = [
    { sourceId: "P", driveFolderId: "p", parentDriveFolderId: null, path: "" },
    { sourceId: "P", driveFolderId: "archive", parentDriveFolderId: "p", path: "Archive" },
    { sourceId: "P", driveFolderId: "c", parentDriveFolderId: "archive", path: "Archive/Child" },
    { sourceId: "P", driveFolderId: "c1", parentDriveFolderId: "c", path: "Archive/Child/Sub" },
    { sourceId: "C", driveFolderId: "c", parentDriveFolderId: "archive", path: "" },
    { sourceId: "C", driveFolderId: "c1", parentDriveFolderId: "c", path: "Sub" },
];
const index = buildChangeIndex(entries, [{ id: "P", name: "Parent" }, { id: "C", name: "Child" }]);

describe("nested sources", () => {
    it("gives a folder to the deepest source whose tree holds it", () => {
        assert.equal(owningEntry(entries.filter((entry) => entry.driveFolderId === "c1"))?.sourceId, "C");
        assert.equal(owningEntry(entries.filter((entry) => entry.driveFolderId === "archive"))?.sourceId, "P");
    });

    it("leaves the nested source's folders out of the parent's files", () => {
        const owned = ownedFolderIds([
            { id: "p", parentId: null, path: "" },
            { id: "archive", parentId: "p", path: "Archive" },
            { id: "c", parentId: "archive", path: "Archive/Child" },
            { id: "c1", parentId: "c", path: "Archive/Child/Sub" },
        ], new Set(["c"]));

        assert.deepEqual([...owned], ["p", "archive"]);
    });

    it("never lets the parent touch a nested source's document in a full diff", () => {
        const plan = planFullSync({
            sourceId: "P",
            // The engine passes the files of the folders the parent owns only.
            files: [],
            treeFileIds: new Set(["child-doc"]),
            documents: [document("child-doc", { sourceId: "C" })],
            kept: new Set(),
        });

        assert.deepEqual(plan, { create: [], update: [], remove: [], report: { added: 0, updated: 0, moved: 0, removed: 0, unchanged: 0, skipped: 0, errors: 0 } });
    });

    it("gives the documents of a removed source to the source around it", () => {
        assert.equal(enclosingSourceId("C", entries.filter((entry) => entry.driveFolderId === "c")), "P");
        assert.equal(enclosingSourceId("P", entries.filter((entry) => entry.driveFolderId === "p")), null);
    });
});

describe("change routing", () => {
    const documents = new Map([
        ["child-doc", { id: "d-child", sourceId: "C" }],
        ["parent-doc", { id: "d-parent", sourceId: "P" }],
        ["manual-doc", { id: "d-manual", sourceId: null }],
    ]);
    const route = (...changes: Parameters<typeof routeChanges>[0]) => routeChanges(changes, index, documents);

    it("routes a file to the deepest source holding its folder", () => {
        const routing = route({ fileId: "new", removed: false, item: item("new", { parentId: "c1" }) });
        assert.deepEqual(routing.files.map((routed) => [routed.sourceId, routed.folderPath]), [["C", "Sub"]]);

        const inParent = route({ fileId: "new", removed: false, item: item("new", { parentId: "archive" }) });
        assert.deepEqual(inParent.files.map((routed) => [routed.sourceId, routed.folderPath]), [["P", "Archive"]]);
    });

    it("removes the document of a file deleted, trashed or moved out of every source", () => {
        assert.deepEqual(route({ fileId: "child-doc", removed: true, item: null }).removals, ["d-child"]);
        assert.deepEqual(route({ fileId: "parent-doc", removed: false, item: item("parent-doc", { trashed: true }) }).removals, ["d-parent"]);
    });

    it("never removes a live file whose folder the index does not know: its source's full diff decides", () => {
        // Moved out of every source, or into a folder created in the same batch.
        const movedOut = route({ fileId: "parent-doc", removed: false, item: item("parent-doc", { parentId: "elsewhere" }) });
        assert.deepEqual(movedOut.removals, []);
        assert.deepEqual(movedOut.resync, ["P"]);

        const intoNewFolder = route(
            { fileId: "new-folder", removed: false, item: folder("new-folder", "c1") },
            { fileId: "child-doc", removed: false, item: item("child-doc", { parentId: "new-folder" }) },
        );
        assert.deepEqual(intoNewFolder.removals, []);
        assert.ok(intoNewFolder.resync.includes("C"));
    });

    it("leaves the removals of a resynced source to its full diff, and removes nothing of a source whose root is gone", () => {
        const resynced = route(
            { fileId: "x", removed: false, item: folder("x", "archive") },
            { fileId: "parent-doc", removed: true, item: null },
        );
        assert.deepEqual(resynced.removals, []);

        const rootGone = route({ fileId: "c", removed: true, item: null }, { fileId: "child-doc", removed: true, item: null });
        assert.deepEqual(rootGone.removals, []);
    });

    it("ignores the files out of every source, and the documents added by hand", () => {
        const routing = route(
            { fileId: "other", removed: false, item: item("other", { parentId: "elsewhere" }) },
            { fileId: "manual-doc", removed: true, item: null },
        );
        assert.deepEqual(routing, { files: [], removals: [], resync: [], rootGone: [] });
    });

    it("resyncs the sources a folder moves into (first) and out of", () => {
        // "c1" moves from the child to the parent's Archive folder.
        const routing = route({ fileId: "c1", removed: false, item: folder("c1", "archive", "Sub") });
        assert.deepEqual(routing.resync.sort(), ["C", "P"]);

        // A new folder moved into the child: the child lists it; the parent too, its index holds the child's folders.
        const movedIn = route({ fileId: "x", removed: false, item: folder("x", "c1") });
        assert.deepEqual(movedIn.resync, ["P", "C"]);

        // Moved out of every source.
        assert.deepEqual(route({ fileId: "archive", removed: false, item: folder("archive", "elsewhere", "Archive") }).resync, ["P"]);
    });

    it("ignores a folder change that moves and renames nothing", () => {
        assert.deepEqual(route({ fileId: "archive", removed: false, item: folder("archive", "p", "Archive") }).resync, []);
        assert.deepEqual(route({ fileId: "c", removed: false, item: folder("c", "archive", "Child") }).resync, []);
    });

    it("stops a source whose root folder is gone, without resyncing it", () => {
        const routing = route({ fileId: "c", removed: true, item: null });
        assert.deepEqual(routing.rootGone, ["C"]);
        assert.deepEqual(routing.resync, ["P"]);
    });

    it("keeps the last change of a file", () => {
        const routing = route(
            { fileId: "new", removed: false, item: item("new", { parentId: "c1" }) },
            { fileId: "new", removed: false, item: item("new", { parentId: "elsewhere" }) },
        );
        assert.deepEqual(routing.files, []);
    });
});

describe("changed files", () => {
    it("are created, updated and moved like in a full diff", () => {
        const plan = planChangedFiles({
            sourceId: "C",
            sourceName: "Child",
            files: [
                { item: item("fresh", { parentId: "c1" }), folderPath: "Sub" },
                { item: item("child-doc", { checksum: "v2" }), folderPath: "Sub" },
                { item: item("odd.xyz", { format: null }), folderPath: "Sub" },
            ],
            documents: [document("child-doc", { sourceId: "C", sourcePath: "Child/Sub" })],
        });

        assert.deepEqual(plan.create.map((created) => [created.id, created.sourcePath]), [["fresh", "Child/Sub"]]);
        assert.deepEqual(plan.update.map((update) => update.content), [{ checksum: "v2", fileSize: 10 }]);
    });
});
