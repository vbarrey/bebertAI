import { IndexingStatus, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { sourceFolder } from "@/lib/documents/import";

import type { PendingRemoval, SyncReport } from "@/lib/knowledge/sync";

export type KnowledgeSourceCounts = {
    documents: number;
    indexed: number;
    inProgress: number;
    failed: number;
    // Images found without content (Document.emptyContent).
    empty: number;
};

export type KnowledgeSourceState = "syncing" | "ok" | "error" | "paused";

// A sync started longer ago than that was cut (worker stopped): no longer shown as running.
const STALE_SYNC_MS = 60 * 60 * 1000;

function emptyCounts(): KnowledgeSourceCounts {
    return { documents: 0, indexed: 0, inProgress: 0, failed: 0, empty: 0 };
}

function addStatus(counts: KnowledgeSourceCounts, status: IndexingStatus, count: number) {
    counts.documents += count;
    if (status === IndexingStatus.PROCESSED) counts.indexed += count;
    else if (status === IndexingStatus.PENDING || status === IndexingStatus.PROCESSING) counts.inProgress += count;
    else if (status === IndexingStatus.FAILED) counts.failed += count;
}

async function countsOf(where: Prisma.DocumentWhereInput): Promise<KnowledgeSourceCounts> {
    const counts = emptyCounts();
    const [statuses, empty] = await Promise.all([
        prisma.document.groupBy({ by: ["indexingStatus"], where, _count: true }),
        prisma.document.count({ where: { ...where, emptyContent: true } }),
    ]);
    for (const { indexingStatus, _count } of statuses) addStatus(counts, indexingStatus, _count);
    counts.empty = empty;
    return counts;
}

function sourceState(source: { syncEnabled: boolean; syncingSince: Date | null; syncError: string | null }): KnowledgeSourceState {
    if (!source.syncEnabled) return "paused";
    if (source.syncingSince && Date.now() - source.syncingSince.getTime() < STALE_SYNC_MS) return "syncing";
    return source.syncError ? "error" : "ok";
}

const SOURCE_SELECT = {
    id: true,
    name: true,
    driveFolderId: true,
    driveId: true,
    ownerProjectId: true,
    syncEnabled: true,
    syncingSince: true,
    lastSyncedAt: true,
    lastFullSyncAt: true,
    lastSyncReport: true,
    syncError: true,
    pendingRemoval: true,
    createdAt: true,
} satisfies Prisma.KnowledgeSourceSelect;

function present<T extends Prisma.KnowledgeSourceGetPayload<{ select: typeof SOURCE_SELECT }>>(source: T) {
    return {
        ...source,
        state: sourceState(source),
        lastSyncReport: source.lastSyncReport as SyncReport | null,
        pendingRemoval: source.pendingRemoval as PendingRemoval | null,
    };
}

/**
 * The user's sources: their synced Drive folders, then the two computed ones, "Ajouts manuels" (documents added by
 * hand, no source) and "Depuis les conversations" (documents created from a chat attachment, no source).
 */
export async function listKnowledgeSources(userId: string) {
    const sources = await prisma.knowledgeSource.findMany({ where: { userId }, select: SOURCE_SELECT, orderBy: { name: "asc" } });

    const [statuses, empty, manual, conversations] = await Promise.all([
        prisma.document.groupBy({ by: ["sourceId", "indexingStatus"], where: { userId, sourceId: { not: null } }, _count: true }),
        prisma.document.groupBy({ by: ["sourceId"], where: { userId, sourceId: { not: null }, emptyContent: true }, _count: true }),
        countsOf({ userId, sourceId: null, attachments: { none: {} } }),
        countsOf({ userId, sourceId: null, attachments: { some: {} } }),
    ]);

    const counts = new Map(sources.map((source) => [source.id, emptyCounts()]));
    for (const { sourceId, indexingStatus, _count } of statuses) addStatus(counts.get(sourceId!) ?? emptyCounts(), indexingStatus, _count);
    for (const { sourceId, _count } of empty) {
        const sourceCounts = counts.get(sourceId!);
        if (sourceCounts) sourceCounts.empty = _count;
    }

    return {
        sources: sources.map((source) => ({ ...present(source), counts: counts.get(source.id)! })),
        manual,
        conversations,
    };
}

/**
 * One source of the user with its folder tree (flat, parents first: parentDriveFolderId links them), each folder
 * with the number of documents directly in it. Null when the user has no such source.
 */
export async function getKnowledgeSource(userId: string, sourceId: string) {
    const source = await prisma.knowledgeSource.findUnique({
        where: { id: sourceId, userId },
        select: { ...SOURCE_SELECT, folders: { select: { driveFolderId: true, parentDriveFolderId: true, path: true } } },
    });

    if (!source) return null;

    const [counts, byPath] = await Promise.all([
        countsOf({ sourceId: source.id }),
        prisma.document.groupBy({ by: ["sourcePath"], where: { sourceId: source.id }, _count: true }),
    ]);
    const documentsByPath = new Map(byPath.map(({ sourcePath, _count }) => [sourcePath, _count]));

    return {
        ...present(source),
        counts,
        folders: source.folders
            .sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path))
            .map((folder) => ({
                ...folder,
                // The documents' sourcePath, as the sync computes it (documentSourcePath).
                documentCount: documentsByPath.get(sourceFolder([source.name, folder.path, "_"].filter(Boolean).join("/"))) ?? 0,
            })),
    };
}
