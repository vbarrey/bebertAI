// The Drive folder sync with its I/O: reads Drive and the database, asks sync.ts, writes. Run by the drive-sync worker
// (src/workers/drive-sync.ts), one job at a time; the server actions only create sources and queue jobs.

import crypto from "node:crypto";
import { IndexingStatus, JobStatus, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { calculateFileChecksumFromStream } from "@/lib/documents/checksum";
import { importDocuments } from "@/lib/documents/import";
import { GoogleDriveAuthError } from "@/lib/google-drive/auth";
import {
    downloadDriveFile,
    getDriveItem,
    getStartPageToken,
    GoogleDriveApiError,
    isDriveId,
    isExpiredPageToken,
    listChanges,
    listDriveTree,
    type DriveChange,
    type DriveItem,
} from "@/lib/google-drive/client";
import { deleteUserDocument } from "@/lib/mutations/document";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { enqueueIndexingJob } from "@/lib/queue/indexing";

import {
    addReports,
    buildChangeIndex,
    documentSourcePath,
    emptyReport,
    enclosingSourceId,
    exceedsSafetyLimit,
    ownedFolderIds,
    planChangedFiles,
    planFullSync,
    recentRemovals,
    routeChanges,
    safetyStopMessage,
    type PendingRemoval,
    type SyncDocument,
    type SyncPlan,
    type SyncReport,
} from "./sync";

export const RECONNECT_DRIVE = "Reconnectez Google Drive";
export const FOLDER_GONE = "Dossier introuvable ou partage retiré";
const SYNC_FAILED = "La synchronisation a échoué, elle sera retentée.";

/** A refusal for the user, in French: returned by the actions as it is. */
export class KnowledgeSourceError extends Error {
    name = "KnowledgeSourceError";
}

/** The Drive calls of the sync: replaced in the tests. */
export type DriveApi = {
    getItem: typeof getDriveItem;
    listTree: typeof listDriveTree;
    getStartPageToken: typeof getStartPageToken;
    listChanges: typeof listChanges;
    checksum: (userId: string, fileId: string) => Promise<string>;
};

export const driveApi: DriveApi = {
    getItem: getDriveItem,
    listTree: listDriveTree,
    getStartPageToken,
    listChanges,
    checksum: async (userId, fileId) => calculateFileChecksumFromStream(await downloadDriveFile(userId, fileId)),
};

const SYNC_DOCUMENT_SELECT = {
    id: true,
    sourceId: true,
    sourceRef: true,
    checksum: true,
    displayName: true,
    sourcePath: true,
    fileSize: true,
    sourceModifiedTime: true,
} satisfies Prisma.DocumentSelect;

type EngineDocument = SyncDocument & { fileSize: number | null; sourceModifiedTime: string | null };

function userDocuments(userId: string): Promise<EngineDocument[]> {
    return prisma.document.findMany({ where: { userId }, select: SYNC_DOCUMENT_SELECT });
}

function readPendingRemoval(value: Prisma.JsonValue | null): PendingRemoval {
    const stored = (value ?? {}) as Partial<PendingRemoval>;
    return { pending: stored.pending ?? [], kept: stored.kept ?? [] };
}

function folderMissing(error: unknown) {
    return error instanceof KnowledgeSourceError || (error instanceof GoogleDriveApiError && error.status === 404);
}

async function getSourceRoot(drive: DriveApi, userId: string, folderId: string) {
    const root = await drive.getItem(userId, folderId);

    if (!root.isFolder || root.trashed) throw new KnowledgeSourceError(FOLDER_GONE);

    return root;
}

/**
 * The Drive folder before it becomes a source: its size, what the base already has, and the sources it would nest
 * with (the UI asks before creating a source inside or around another one). Nothing is written.
 */
export async function previewDriveFolder(userId: string, folderId: string, drive: DriveApi = driveApi) {
    if (!isDriveId(folderId)) throw new KnowledgeSourceError("Dossier introuvable dans Google Drive.");

    const root = await getSourceRoot(drive, userId, folderId);
    const tree = await drive.listTree(userId, root.id);
    const supported = tree.files.filter((file) => file.format);
    const documents = await prisma.document.findMany({ where: { userId }, select: { sourceRef: true, checksum: true } });
    const refs = new Set(documents.map((document) => document.sourceRef));
    const checksums = new Set(documents.map((document) => document.checksum));
    const alreadyInBase = supported.filter((file) => refs.has(file.id) || (file.checksum && checksums.has(file.checksum))).length;

    const folderIds = new Set(tree.folders.map((folder) => folder.id));
    const sources = await prisma.knowledgeSource.findMany({
        where: { userId },
        select: { id: true, name: true, driveFolderId: true, folders: { where: { driveFolderId: folderId }, select: { path: true } } },
    });

    return {
        name: root.name,
        folderCount: tree.folders.length - 1,
        fileCount: supported.length,
        alreadyInBase,
        newCount: supported.length - alreadyInBase,
        unsupportedCount: tree.files.length - supported.length,
        alreadySynced: sources.find((source) => source.driveFolderId === folderId) ?? null,
        nested: sources
            .filter((source) => source.driveFolderId !== folderId)
            .flatMap((source) => {
                const kind = folderIds.has(source.driveFolderId) ? "contains" as const : source.folders.length > 0 ? "inside" as const : null;
                return kind ? [{ kind, source: { id: source.id, name: source.name } }] : [];
            }),
    };
}

/**
 * Creates the source of a Drive folder, its first full diff to be run by the worker (queued by the caller). The
 * account's changes cursor is taken first when it has none: no change made during that diff is missed.
 */
export async function createSource(
    userId: string,
    { folderId, ownerProjectId = null, syncEnabled = true }: { folderId: string; ownerProjectId?: string | null; syncEnabled?: boolean },
    drive: DriveApi = driveApi,
) {
    if (!isDriveId(folderId)) throw new KnowledgeSourceError("Dossier introuvable dans Google Drive.");

    if (ownerProjectId && !(await prisma.project.count({ where: { id: ownerProjectId, userId } }))) {
        throw new KnowledgeSourceError("Projet introuvable.");
    }

    if (await prisma.knowledgeSource.count({ where: { userId, driveFolderId: folderId } })) {
        throw new KnowledgeSourceError("Ce dossier est déjà synchronisé.");
    }

    const root = await getSourceRoot(drive, userId, folderId);
    const connection = await prisma.googleDriveConnection.findUnique({ where: { userId }, select: { changesPageToken: true } });

    if (!connection) throw new GoogleDriveAuthError();

    if (!connection.changesPageToken) {
        await prisma.googleDriveConnection.update({
            where: { userId },
            data: { changesPageToken: await drive.getStartPageToken(userId) },
        });
    }

    return prisma.knowledgeSource.create({
        data: {
            userId,
            name: root.name,
            driveFolderId: root.id,
            driveId: root.driveId,
            ownerProjectId,
            syncEnabled,
            syncingSince: new Date(),
            folders: { create: { driveFolderId: root.id, parentDriveFolderId: root.parentId, path: "" } },
        },
    });
}

type SyncSource = {
    id: string;
    userId: string;
    name: string;
    ownerProjectId: string | null;
    removalWindowStart: Date | null;
    removalWindowCount: number;
};

/**
 * Writes a plan: documents created (indexed through the import, as a Drive import does), updated (a changed content
 * is read and indexed again), moved or attached (names only, nothing read again), removed unless the safety stop
 * holds the removals (counted with those of the last 24 hours). Returns the report and the removals held, if any.
 */
async function applyPlan(source: SyncSource, plan: SyncPlan, documentCount: number): Promise<{ report: SyncReport; held: string[] | null }> {
    const report = { ...plan.report };
    const jobIds: string[] = [];

    for (const update of plan.update) {
        try {
            const jobId = await prisma.$transaction(async (tx) => {
                const document = await tx.document.update({
                    where: { id: update.documentId },
                    data: {
                        sourceId: update.sourceId,
                        displayName: update.displayName,
                        sourcePath: update.sourcePath,
                        ...(update.modifiedTime !== undefined && { sourceModifiedTime: update.modifiedTime }),
                        ...(update.content && {
                            checksum: update.content.checksum,
                            fileSize: update.content.fileSize,
                            // Another file: extracted and chunked again, not only embedded (reusesChunks).
                            chunkedWith: null,
                            emptyContent: null,
                        }),
                    },
                    select: { indexingStatus: true },
                });

                // A document waiting for its indexing reads the new file anyway.
                if (!update.content || document.indexingStatus === IndexingStatus.PENDING) return null;

                await tx.document.update({ where: { id: update.documentId }, data: { indexingStatus: IndexingStatus.PENDING } });
                return (await tx.indexingJob.create({ data: { documentId: update.documentId, status: JobStatus.QUEUED } })).id;
            });

            if (jobId) jobIds.push(jobId);
        } catch (error) {
            console.error(`Drive sync: update of document ${update.documentId} failed:`, error);
            report.errors++;
            if (update.content) report.updated--;
            else report.moved--;
        }
    }

    if (jobIds.length > 0) {
        const pipelineConfig = await getPipelineConfig();
        for (const jobId of jobIds) await enqueueIndexingJob(jobId, pipelineConfig);
    }

    if (plan.create.length > 0) {
        const connection = await prisma.googleDriveConnection.findUnique({ where: { userId: source.userId }, select: { email: true } });
        const { documents } = await importDocuments(
            source.userId,
            plan.create.map((file) => ({
                id: crypto.randomUUID(),
                storagePath: null,
                displayName: file.name,
                format: file.format!,
                checksum: file.checksum!,
                fileSize: file.size ?? 0,
                sourceType: "GOOGLE_DRIVE",
                sourceRef: file.id,
                driveAccountEmail: connection?.email ?? null,
                sourcePath: file.sourcePath,
                sourceId: source.id,
                sourceModifiedTime: file.modifiedTime,
            })),
            new Map(),
            true,
            source.ownerProjectId,
        );
        // Imported meanwhile with the same content: skipped by the import.
        report.skipped += plan.create.length - documents.length;
        report.added = documents.length;
    }

    const now = new Date();
    const recent = recentRemovals(source, now);

    if (exceedsSafetyLimit(plan.remove.length, documentCount, recent)) {
        report.removed = 0;
        return { report, held: plan.remove };
    }

    for (const documentId of plan.remove) {
        try {
            await deleteUserDocument(source.userId, documentId);
        } catch (error) {
            console.error(`Drive sync: removal of document ${documentId} failed:`, error);
            report.errors++;
            report.removed--;
        }
    }

    if (report.removed > 0) {
        await prisma.knowledgeSource.update({
            where: { id: source.id },
            data: recent > 0
                ? { removalWindowCount: { increment: report.removed } }
                : { removalWindowStart: now, removalWindowCount: report.removed },
        });
    }

    return { report, held: null };
}

/**
 * Supported files Drive gave no checksum for (rare: it gives one for every file it stores). The document's checksum
 * is reused while Drive's modifiedTime and size are those it was read with; otherwise the file is read, one at a
 * time. Without a checksum, the file counts as an error.
 */
async function withChecksums<T extends DriveItem>(drive: DriveApi, userId: string, files: T[], documents: EngineDocument[]): Promise<T[]> {
    const byRef = new Map(documents.filter((document) => document.sourceRef).map((document) => [document.sourceRef!, document]));
    const result: T[] = [];

    for (const file of files) {
        const document = byRef.get(file.id);

        if (file.checksum || !file.format) {
            result.push(file);
        } else if (document && document.sourceModifiedTime === file.modifiedTime && document.fileSize === file.size) {
            result.push({ ...file, checksum: document.checksum });
        } else {
            try {
                const checksum = await drive.checksum(userId, file.id);
                // Same content: kept with the version read, not read again next time.
                if (document?.checksum === checksum) {
                    await prisma.document.update({ where: { id: document.id }, data: { sourceModifiedTime: file.modifiedTime } });
                }
                result.push({ ...file, checksum });
            } catch (error) {
                console.error(`Drive sync: checksum of ${file.id} failed:`, error);
                result.push(file);
            }
        }
    }

    return result;
}

type SyncFailure = "gone" | "retry";

/**
 * The error of a failed sync, set on the source (or on every source of the user for a Drive connection to redo).
 * Nothing is thrown to the caller: the next sync tries again. "gone": the source's folder is out of reach, retrying
 * soon does not help; "retry": the sync has to run again.
 */
async function recordSyncError(userId: string, sourceIds: string[] | "all", error: unknown): Promise<SyncFailure> {
    if (error instanceof GoogleDriveAuthError) {
        await prisma.knowledgeSource.updateMany({ where: { userId }, data: { syncError: RECONNECT_DRIVE, syncingSince: null } });
        return "retry";
    }

    if (sourceIds !== "all" && folderMissing(error)) {
        await prisma.knowledgeSource.updateMany({ where: { id: { in: sourceIds } }, data: { syncError: FOLDER_GONE, syncingSince: null } });
        return "gone";
    }

    console.error(`Drive sync failed (user ${userId}):`, error);

    // A changes run failing (Drive or the network out of reach) is tried again in a minute: no source flagged.
    if (sourceIds === "all") return "retry";

    await prisma.knowledgeSource.updateMany({
        where: { id: { in: sourceIds } },
        data: { syncError: SYNC_FAILED, syncingSince: null },
    });
    return "retry";
}

/**
 * The removals of a full diff, checked one by one in Drive: a file still there, in a folder of another source, was
 * moved to it (that source attaches it, possibly later: paused, or synced after this one). A file Drive cannot tell
 * about (error other than 404) is not removed on a guess.
 */
async function confirmRemovals(drive: DriveApi, source: SyncSource, documents: EngineDocument[], plan: SyncPlan) {
    const otherFolders = new Set((await prisma.knowledgeSourceFolder.findMany({
        where: { source: { userId: source.userId }, sourceId: { not: source.id } },
        select: { driveFolderId: true },
    })).map((entry) => entry.driveFolderId));
    const refs = new Map(documents.map((document) => [document.id, document.sourceRef]));
    const confirmed: string[] = [];

    for (const documentId of plan.remove) {
        try {
            const item = await drive.getItem(source.userId, refs.get(documentId)!);
            if (!item.trashed && item.parentId && otherFolders.has(item.parentId)) continue;
        } catch (error) {
            if (!(error instanceof GoogleDriveApiError && error.status === 404)) {
                if (error instanceof GoogleDriveAuthError) throw error;
                console.error(`Drive sync: check of document ${documentId} failed:`, error);
                plan.report.errors++;
                continue;
            }
        }
        confirmed.push(documentId);
    }

    plan.remove = confirmed;
    plan.report.removed = confirmed.length;
}

/**
 * Adds the removals held by a stop to those waiting for the user, written over what the source has now: a "Garder"
 * clicked while the sync ran is not undone. The documents whose file came back (not `stillMissing`) leave both lists.
 */
async function savePendingRemoval(sourceId: string, held: string[], stillMissing: (id: string) => boolean, documentCount: number) {
    const current = readPendingRemoval((await prisma.knowledgeSource.findUnique({ where: { id: sourceId }, select: { pendingRemoval: true } }))?.pendingRemoval ?? null);
    const kept = current.kept.filter(stillMissing);
    const pending = [...new Set([...current.pending.filter(stillMissing), ...held])].filter((id) => !kept.includes(id));

    await prisma.knowledgeSource.update({
        where: { id: sourceId },
        data: {
            pendingRemoval: pending.length > 0 || kept.length > 0 ? { pending, kept } : Prisma.DbNull,
            syncError: pending.length > 0 ? safetyStopMessage(pending.length, documentCount) : null,
        },
    });
}

/**
 * The full diff of a source against its Drive folder. `attachOnly` (scripts/attach-drive-sources.ts): the folder
 * index is written and the documents found are attached, nothing else; the report tells what a full diff would do.
 */
export async function runFullSync(sourceId: string, { attachOnly = false } = {}, drive: DriveApi = driveApi): Promise<SyncReport | null> {
    const result = await syncSource(sourceId, attachOnly, drive);
    return "report" in result ? result.report : null;
}

async function syncSource(sourceId: string, attachOnly: boolean, drive: DriveApi): Promise<{ report: SyncReport } | { failure: SyncFailure }> {
    const source = await prisma.knowledgeSource.findUnique({ where: { id: sourceId } });
    if (!source) return { failure: "gone" };

    await prisma.knowledgeSource.update({ where: { id: source.id }, data: { syncingSince: new Date() } });

    try {
        const root = await getSourceRoot(drive, source.userId, source.driveFolderId);
        const tree = await drive.listTree(source.userId, root.id);
        const folderIds = new Set(tree.folders.map((folder) => folder.id));
        const nestedRoots = new Set(
            (await prisma.knowledgeSource.findMany({ where: { userId: source.userId, id: { not: source.id } }, select: { driveFolderId: true } }))
                .map((other) => other.driveFolderId)
                .filter((id) => id !== root.id && folderIds.has(id)),
        );
        const owned = ownedFolderIds(tree.folders, nestedRoots);
        const paths = new Map(tree.folders.map((folder) => [folder.id, folder.path]));
        const documents = await userDocuments(source.userId);
        const files = await withChecksums(drive, source.userId, tree.files
            .filter((file) => file.format && owned.has(file.parentId!))
            .map((file) => ({ ...file, sourcePath: documentSourcePath(root.name, paths.get(file.parentId!)!, file.name) })), documents);

        const pendingRemoval = readPendingRemoval(source.pendingRemoval);
        const treeFileIds = new Set(tree.files.map((file) => file.id));
        const plan = planFullSync({
            sourceId: source.id,
            files,
            treeFileIds,
            documents,
            // Held by a stop or kept by the user: removed only by the user.
            kept: new Set([...pendingRemoval.kept, ...pendingRemoval.pending]),
        });
        const documentCount = documents.filter((document) => document.sourceId === source.id).length;

        await prisma.$transaction([
            prisma.knowledgeSourceFolder.deleteMany({ where: { sourceId: source.id } }),
            prisma.knowledgeSourceFolder.createMany({
                data: tree.folders.map((folder) => ({
                    sourceId: source.id,
                    driveFolderId: folder.id,
                    parentDriveFolderId: folder.parentId ?? root.parentId,
                    path: folder.path,
                })),
            }),
            prisma.knowledgeSource.update({ where: { id: source.id }, data: { name: root.name, driveId: root.driveId } }),
        ]);

        if (attachOnly) {
            // A changed content is left to the next sync: its checksum and modifiedTime stay as they were read.
            const update = plan.update.map((change) => change.content ? { ...change, content: null, modifiedTime: undefined } : change);
            await applyPlan({ ...source, name: root.name }, { ...plan, create: [], remove: [], update }, documentCount);
            await prisma.knowledgeSource.update({
                where: { id: source.id },
                data: { syncingSince: null, lastSyncedAt: new Date(), lastSyncReport: plan.report },
            });
            return { report: plan.report };
        }

        await confirmRemovals(drive, source, documents, plan);
        const { report, held } = await applyPlan({ ...source, name: root.name }, plan, documentCount);
        const now = new Date();

        await prisma.knowledgeSource.update({
            where: { id: source.id },
            data: { syncingSince: null, lastSyncedAt: now, lastFullSyncAt: now, lastSyncReport: report },
        });
        // The held and kept documents whose file came back are synced again like the others.
        await savePendingRemoval(source.id, held ?? [], (id) => documents.some((document) =>
            document.id === id && document.sourceId === source.id && document.sourceRef !== null && !treeFileIds.has(document.sourceRef)), documentCount);

        return { report };
    } catch (error) {
        return { failure: await recordSyncError(source.userId, [source.id], error) };
    }
}

/** Every enabled source of the user; false when one has to run again (a missing folder does not count). */
async function fullSyncOfUser(userId: string, drive: DriveApi): Promise<boolean> {
    const sources = await prisma.knowledgeSource.findMany({ where: { userId, syncEnabled: true }, select: { id: true } });
    let done = true;
    for (const { id } of sources) {
        const result = await syncSource(id, false, drive);
        if ("failure" in result && result.failure === "retry") done = false;
    }
    return done;
}

/**
 * The account's changes since the last run (Changes API), applied to the user's enabled sources. Without a cursor,
 * or with an expired one, a new cursor is taken and every source gets a full diff. The cursor is kept only once
 * everything it covers was applied: a failed sync reads the same changes again.
 */
export async function runChanges(userId: string, drive: DriveApi = driveApi): Promise<void> {
    const connection = await prisma.googleDriveConnection.findUnique({ where: { userId }, select: { changesPageToken: true } });
    if (!connection || !(await prisma.knowledgeSource.count({ where: { userId, syncEnabled: true } }))) return;

    const restart = async () => {
        const startPageToken = await drive.getStartPageToken(userId);
        if (await fullSyncOfUser(userId, drive)) {
            await prisma.googleDriveConnection.update({ where: { userId }, data: { changesPageToken: startPageToken } });
        }
    };

    try {
        if (!connection.changesPageToken) return await restart();

        const changes: DriveChange[] = [];
        let token = connection.changesPageToken;
        let newStartPageToken: string | null = null;

        while (!newStartPageToken) {
            let page;
            try {
                page = await drive.listChanges(userId, token);
            } catch (error) {
                if (isExpiredPageToken(error)) return await restart();
                throw error;
            }
            changes.push(...page.changes);
            newStartPageToken = page.newStartPageToken;
            token = page.nextPageToken ?? token;
            if (!page.nextPageToken && !newStartPageToken) break;
        }

        if (changes.length > 0) await applyChanges(userId, changes, drive);

        await prisma.googleDriveConnection.update({ where: { userId }, data: { changesPageToken: newStartPageToken ?? token } });
        await prisma.knowledgeSource.updateMany({ where: { userId, syncEnabled: true }, data: { lastSyncedAt: new Date() } });
        // Drive answered: the connection error is over.
        await prisma.knowledgeSource.updateMany({ where: { userId, syncError: RECONNECT_DRIVE }, data: { syncError: null } });
    } catch (error) {
        await recordSyncError(userId, "all", error);
    }
}

async function applyChanges(userId: string, changes: DriveChange[], drive: DriveApi) {
    const sources = await prisma.knowledgeSource.findMany({
        where: { userId },
        select: {
            id: true,
            userId: true,
            name: true,
            ownerProjectId: true,
            syncEnabled: true,
            pendingRemoval: true,
            removalWindowStart: true,
            removalWindowCount: true,
        },
    });
    const enabled = new Map(sources.filter((source) => source.syncEnabled).map((source) => [source.id, source]));
    const entries = await prisma.knowledgeSourceFolder.findMany({ where: { source: { userId } } });
    const documents = await userDocuments(userId);
    const routing = routeChanges(changes, buildChangeIndex(entries, sources), new Map(documents.filter((document) => document.sourceRef).map((document) => [document.sourceRef!, document])));

    if (routing.rootGone.length > 0) {
        await prisma.knowledgeSource.updateMany({ where: { id: { in: routing.rootGone } }, data: { syncError: FOLDER_GONE } });
    }

    const reports = new Map<string, SyncReport>();
    const addReport = (sourceId: string, report: SyncReport) => reports.set(sourceId, addReports(reports.get(sourceId) ?? emptyReport(), report));

    for (const [sourceId, source] of enabled) {
        // Held by a stop or kept by the user: removed only by the user.
        const { pending, kept } = readPendingRemoval(source.pendingRemoval);
        const decided = new Set([...pending, ...kept]);
        const routed = routing.files.filter((file) => file.sourceId === sourceId);
        const removals = documents
            .filter((document) => document.sourceId === sourceId && routing.removals.includes(document.id) && !decided.has(document.id))
            .map((document) => document.id);
        if (routed.length === 0 && removals.length === 0) continue;

        // Read again: the previous source's plan may have changed them.
        const current = await userDocuments(userId);
        const items = await withChecksums(drive, userId, routed.map((file) => file.item), current);
        const plan = planChangedFiles({
            sourceId,
            sourceName: source.name,
            files: routed.map((file, index) => ({ item: items[index]!, folderPath: file.folderPath })),
            documents: current,
        });
        plan.remove = removals;
        plan.report.removed = removals.length;

        const documentCount = await prisma.document.count({ where: { sourceId } });
        const { report, held } = await applyPlan(source, plan, documentCount);
        addReport(sourceId, report);

        // The documents removed meanwhile are gone from the list: still missing is still present.
        if (held) await savePendingRemoval(sourceId, held, () => true, documentCount);
    }

    for (const [sourceId, report] of reports) {
        await prisma.knowledgeSource.update({ where: { id: sourceId }, data: { lastSyncReport: report } });
    }

    let failed = false;
    for (const sourceId of routing.resync) {
        if (!enabled.has(sourceId)) continue;
        const result = await syncSource(sourceId, false, drive);
        if ("failure" in result && result.failure === "retry") failed = true;
    }

    if (failed) throw new Error("Drive sync: a full diff failed, the changes will be read again.");
}

/**
 * Removes a source. Its documents go to the source around it if any (its next full diff gives them their paths), else
 * they stay unsynced (`keepDocuments`) or are deleted with their vectors.
 */
export async function removeSource(userId: string, sourceId: string, { keepDocuments }: { keepDocuments: boolean }): Promise<{ enclosingSourceId: string | null }> {
    const source = await prisma.knowledgeSource.findUnique({ where: { id: sourceId, userId } });
    if (!source) throw new KnowledgeSourceError("Source introuvable.");

    const rootEntries = await prisma.knowledgeSourceFolder.findMany({ where: { driveFolderId: source.driveFolderId, source: { userId } } });
    const enclosing = enclosingSourceId(source.id, rootEntries);

    if (enclosing) {
        // Held by a stop or kept by the user: out of sync rather than given to a source that would remove them.
        const { pending, kept } = readPendingRemoval(source.pendingRemoval);
        await prisma.document.updateMany({ where: { sourceId: source.id, id: { in: [...pending, ...kept] } }, data: { sourceId: null } });
        await prisma.document.updateMany({ where: { sourceId: source.id }, data: { sourceId: enclosing } });
    } else if (!keepDocuments) {
        const documents = await prisma.document.findMany({ where: { sourceId: source.id }, select: { id: true } });
        for (const { id } of documents) await deleteUserDocument(userId, id);
    }

    // Its remaining documents lose their source (onDelete: SetNull).
    await prisma.knowledgeSource.delete({ where: { id: source.id } });

    return { enclosingSourceId: enclosing };
}

async function sourceWithPendingRemoval(userId: string, sourceId: string) {
    const source = await prisma.knowledgeSource.findUnique({ where: { id: sourceId, userId }, select: { id: true, pendingRemoval: true } });
    if (!source) throw new KnowledgeSourceError("Source introuvable.");
    return { id: source.id, ...readPendingRemoval(source.pendingRemoval) };
}

/** The removals a safety stop held are confirmed: those documents are deleted. */
export async function confirmPendingRemoval(userId: string, sourceId: string): Promise<number> {
    const { id, pending, kept } = await sourceWithPendingRemoval(userId, sourceId);
    let removed = 0;

    for (const documentId of pending) {
        // Only the source's documents: one that came back or was moved since stays.
        if (await prisma.document.count({ where: { id: documentId, sourceId: id } })) {
            if (await deleteUserDocument(userId, documentId)) removed++;
        }
    }

    await prisma.knowledgeSource.update({
        where: { id },
        data: { pendingRemoval: kept.length > 0 ? { pending: [], kept } : Prisma.DbNull, syncError: null },
    });

    return removed;
}

/** The removals a safety stop held are refused: the documents stay with the source until their file comes back. */
export async function dismissPendingRemoval(userId: string, sourceId: string): Promise<void> {
    const { id, pending, kept } = await sourceWithPendingRemoval(userId, sourceId);

    await prisma.knowledgeSource.update({
        where: { id },
        data: { pendingRemoval: { pending: [], kept: [...new Set([...kept, ...pending])] }, syncError: null },
    });
}
