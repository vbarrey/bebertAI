// The decisions of the Drive folder sync, without I/O: what to create, update, move and remove. The engine
// (sync-engine.ts) reads Drive and the database, asks these functions, then writes.

import { sourceFolder } from "@/lib/documents/import";

import type { DriveChange, DriveItem, DriveTree } from "@/lib/google-drive/client";

export type SyncReport = {
    added: number;
    updated: number;
    moved: number;
    removed: number;
    unchanged: number;
    skipped: number;
    errors: number;
};

export function emptyReport(): SyncReport {
    return { added: 0, updated: 0, moved: 0, removed: 0, unchanged: 0, skipped: 0, errors: 0 };
}

export function addReports(a: SyncReport, b: SyncReport): SyncReport {
    return Object.fromEntries(Object.entries(a).map(([key, value]) => [key, value + b[key as keyof SyncReport]])) as SyncReport;
}

/** The removals a safety stop held for the user (pending), and those the user chose to keep (kept). */
export type PendingRemoval = { pending: string[]; kept: string[] };

/** A document of the user as the sync sees it. */
export type SyncDocument = {
    id: string;
    sourceId: string | null;
    sourceRef: string | null;
    checksum: string;
    displayName: string;
    sourcePath: string | null;
};

/** A supported Drive file of a source's tree, with the sourcePath its document gets. */
export type SourceFile = DriveItem & { sourcePath: string | null };

export type DocumentUpdate = {
    documentId: string;
    sourceId: string;
    displayName: string;
    sourcePath: string | null;
    // The file's content changed: the document is read and indexed again.
    content: { checksum: string; fileSize: number | null } | null;
    // Drive's modifiedTime of the file, kept with the checksum (Document.sourceModifiedTime); undefined: left as it is.
    modifiedTime?: string;
};

export type SyncPlan = {
    create: SourceFile[];
    update: DocumentUpdate[];
    remove: string[];
    report: SyncReport;
};

// Same path as a Drive import of the source's folder gives (import route: relativePath from the imported folder).
export function documentSourcePath(sourceName: string, folderPath: string, fileName: string): string | null {
    return sourceFolder([sourceName, folderPath, fileName].filter(Boolean).join("/"));
}

/**
 * One file of a source against the user's documents. `checksums` (checksum -> document id, "new" for a file created in
 * this plan) is updated with what the plan creates or changes: checksums are unique for their owner.
 */
function planFile(sourceId: string, file: SourceFile, document: SyncDocument | undefined, checksums: Map<string, string>, plan: SyncPlan) {
    if (!document) {
        if (!file.checksum) {
            plan.report.errors++;
        } else if (checksums.has(file.checksum)) {
            // Same content already in the base under another document: no duplicate.
            plan.report.skipped++;
        } else {
            checksums.set(file.checksum, "new");
            plan.create.push(file);
            plan.report.added++;
        }
        return;
    }

    let contentChanged = file.checksum !== null && file.checksum !== document.checksum;
    let contentKept = false;

    if (contentChanged && checksums.has(file.checksum!) && checksums.get(file.checksum!) !== document.id) {
        // Its new content is another document's: kept as it was.
        contentChanged = false;
        contentKept = true;
        plan.report.skipped++;
    }

    const moved = document.displayName !== file.name || document.sourcePath !== file.sourcePath;
    const attached = document.sourceId !== sourceId;

    if (!contentChanged && !moved && !attached) {
        plan.report.unchanged++;
        return;
    }

    if (contentChanged) {
        checksums.delete(document.checksum);
        checksums.set(file.checksum!, document.id);
        plan.report.updated++;
    } else if (moved) {
        plan.report.moved++;
    } else {
        plan.report.unchanged++;
    }

    plan.update.push({
        documentId: document.id,
        sourceId,
        displayName: file.name,
        sourcePath: file.sourcePath,
        content: contentChanged ? { checksum: file.checksum!, fileSize: file.size } : null,
        // Its checksum is not the file's when its content was kept.
        modifiedTime: contentKept ? undefined : file.modifiedTime,
    });
}

function emptyPlan(): SyncPlan {
    return { create: [], update: [], remove: [], report: emptyReport() };
}

/**
 * The full diff of a source: its files (those it owns, supported) against its documents. A document of the user
 * found by its Drive file id joins the source without being read again; a document of the source whose file is no
 * longer anywhere in the tree (`treeFileIds`: nested sources included) is removed, unless the user chose to keep it.
 */
export function planFullSync(input: {
    sourceId: string;
    files: SourceFile[];
    treeFileIds: Set<string>;
    // Every document of the user.
    documents: SyncDocument[];
    kept: Set<string>;
}): SyncPlan {
    const plan = emptyPlan();
    const byRef = new Map(input.documents.filter((document) => document.sourceRef).map((document) => [document.sourceRef!, document]));
    const checksums = new Map(input.documents.map((document) => [document.checksum, document.id]));

    for (const file of input.files) {
        planFile(input.sourceId, file, byRef.get(file.id), checksums, plan);
    }

    plan.remove = input.documents
        .filter((document) => document.sourceId === input.sourceId && document.sourceRef && !input.treeFileIds.has(document.sourceRef))
        .filter((document) => !input.kept.has(document.id))
        .map((document) => document.id);
    plan.report.removed = plan.remove.length;

    return plan;
}

/**
 * More than 10 % of a source's documents, and at least 20, would go: nothing is removed. `recentlyRemoved`: the
 * documents the source lost in the last 24 hours, counted with these removals (the minute runs cannot each remove a
 * little), and with the documents it had before them.
 */
export function exceedsSafetyLimit(removeCount: number, documentCount: number, recentlyRemoved = 0): boolean {
    const removing = removeCount + recentlyRemoved;
    return removeCount > 0 && removing >= 20 && removing > (documentCount + recentlyRemoved) * 0.1;
}

export const REMOVAL_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The removals counted in a source's 24-hour window, at `now`. */
export function recentRemovals(window: { removalWindowStart: Date | null; removalWindowCount: number }, now: Date): number {
    return window.removalWindowStart && now.getTime() - window.removalWindowStart.getTime() < REMOVAL_WINDOW_MS ? window.removalWindowCount : 0;
}

export function safetyStopMessage(removeCount: number, documentCount: number): string {
    return `Synchronisation arrêtée : ${removeCount} documents ont disparu (${Math.round((removeCount / Math.max(documentCount, 1)) * 100)} %)`;
}

/** A folder of a source's index (KnowledgeSourceFolder). */
export type FolderEntry = { sourceId: string; driveFolderId: string; parentDriveFolderId: string | null; path: string };

function depth(path: string) {
    return path ? path.split("/").length : 0;
}

/**
 * Of the sources whose tree holds a folder, the one it belongs to: the most specific (deepest root), i.e. the one
 * where its path is the shortest.
 */
export function owningEntry(entries: FolderEntry[]): FolderEntry | null {
    return entries.reduce<FolderEntry | null>((best, entry) => (!best || depth(entry.path) < depth(best.path) ? entry : best), null);
}

/**
 * The folders of a tree the source owns: all but the trees of the nested sources (their roots in `nestedRoots`).
 * The tree lists parents before children.
 */
export function ownedFolderIds(folders: DriveTree["folders"], nestedRoots: Set<string>): Set<string> {
    const owned = new Set<string>();

    for (const folder of folders) {
        if (nestedRoots.has(folder.id)) continue;
        if (folder.parentId === null || owned.has(folder.parentId)) owned.add(folder.id);
    }

    return owned;
}

/**
 * The source that takes the documents of a removed source: the deepest other source whose tree holds its root.
 */
export function enclosingSourceId(removedSourceId: string, rootEntries: FolderEntry[]): string | null {
    return owningEntry(rootEntries.filter((entry) => entry.sourceId !== removedSourceId))?.sourceId ?? null;
}

export type ChangeIndex = {
    // Folder id -> its entries, one per source whose tree holds it.
    folders: Map<string, FolderEntry[]>;
    // Source id -> its root folder's name (the source's name).
    sourceNames: Map<string, string>;
};

export function buildChangeIndex(entries: FolderEntry[], sources: { id: string; name: string }[]): ChangeIndex {
    const folders = new Map<string, FolderEntry[]>();

    for (const entry of entries) {
        folders.set(entry.driveFolderId, [...(folders.get(entry.driveFolderId) ?? []), entry]);
    }

    return { folders, sourceNames: new Map(sources.map((source) => [source.id, source.name])) };
}

export type ChangeRouting = {
    // A file to create or update in the source that owns it, with its folder's path in that source.
    files: { sourceId: string; item: DriveItem; folderPath: string }[];
    // Documents whose file was deleted, trashed, or moved out of every source.
    removals: string[];
    // Sources whose folders changed: a full diff, those gaining folders first (their documents are moved, not
    // removed and created again).
    resync: string[];
    // Sources whose root folder was deleted, trashed or unshared.
    rootGone: string[];
};

/**
 * Routes the account's changes with the folder index of the user's sources. Later changes of a file win.
 */
export function routeChanges(changes: DriveChange[], index: ChangeIndex, documentsByRef: Map<string, { id: string; sourceId: string | null }>): ChangeRouting {
    const latest = new Map(changes.filter((change) => change.fileId).map((change) => [change.fileId, change]));
    const gainers = new Set<string>();
    const losers = new Set<string>();
    const rootGone = new Set<string>();
    const files: ChangeRouting["files"] = [];
    const removals: { id: string; sourceId: string }[] = [];

    for (const change of latest.values()) {
        const item = change.item;
        const gone = change.removed || !item || item.trashed;
        const before = index.folders.get(change.fileId) ?? [];

        if (item?.isFolder || (gone && before.length > 0)) {
            const after = gone ? [] : index.folders.get(item!.parentId ?? "") ?? [];

            for (const entry of before) {
                if (entry.path === "") {
                    // The source's own root: gone, the source stops; renamed, its documents' paths change.
                    if (gone) rootGone.add(entry.sourceId);
                    else if (item!.name !== index.sourceNames.get(entry.sourceId)) losers.add(entry.sourceId);
                    continue;
                }

                const unchanged = !gone && entry.parentDriveFolderId === item!.parentId && entry.path.split("/").at(-1) === item!.name;
                if (!unchanged) losers.add(entry.sourceId);
            }

            for (const entry of after) {
                if (!before.some((known) => known.sourceId === entry.sourceId)) gainers.add(entry.sourceId);
            }
            continue;
        }

        const document = documentsByRef.get(change.fileId);
        const owner = gone ? null : owningEntry(index.folders.get(item!.parentId ?? "") ?? []);

        if (owner) {
            files.push({ sourceId: owner.sourceId, item: item!, folderPath: owner.path });
        } else if (document?.sourceId) {
            // Deleted, trashed or out of reach: removed. Still there, in a folder the index does not know (created in
            // this same batch, or out of every source): its source's full diff decides, a file is never removed on a
            // guess.
            if (gone) removals.push({ id: document.id, sourceId: document.sourceId });
            else losers.add(document.sourceId);
        }
    }

    const resync = [...gainers, ...[...losers].filter((id) => !gainers.has(id))].filter((id) => !rootGone.has(id));
    const untouched = (sourceId: string) => !resync.includes(sourceId) && !rootGone.has(sourceId);

    return {
        files: files.filter((file) => untouched(file.sourceId)),
        // The sources resynced remove through their full diff; those whose root is gone remove nothing.
        removals: removals.filter((removal) => untouched(removal.sourceId)).map((removal) => removal.id),
        resync,
        rootGone: [...rootGone],
    };
}

/**
 * The files routed to one source, as a plan: created, updated or moved like in a full diff.
 */
export function planChangedFiles(input: {
    sourceId: string;
    sourceName: string;
    files: { item: DriveItem; folderPath: string }[];
    documents: SyncDocument[];
}): SyncPlan {
    const plan = emptyPlan();
    const byRef = new Map(input.documents.filter((document) => document.sourceRef).map((document) => [document.sourceRef!, document]));
    const checksums = new Map(input.documents.map((document) => [document.checksum, document.id]));

    for (const { item, folderPath } of input.files) {
        if (!item.format) continue;
        planFile(input.sourceId, { ...item, sourcePath: documentSourcePath(input.sourceName, folderPath, item.name) }, byRef.get(item.id), checksums, plan);
    }

    return plan;
}
