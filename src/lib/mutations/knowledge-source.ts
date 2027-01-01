"use server";

// The actions on the synced Drive folders (src/lib/knowledge), for the "Base de connaissance" page. A user manages
// their own sources, as they import from their own Drive. Errors are returned, not thrown: a thrown error reaches the
// browser as a generic one.

import { GoogleDriveAuthError } from "@/lib/google-drive/auth";
import { GoogleDriveApiError } from "@/lib/google-drive/client";
import {
    confirmPendingRemoval as confirmRemoval,
    createSource,
    dismissPendingRemoval as dismissRemoval,
    KnowledgeSourceError,
    previewDriveFolder,
    RECONNECT_DRIVE,
    removeSource,
} from "@/lib/knowledge/sync-engine";
import { prisma } from "@/lib/prisma";
import { enqueueFullSync } from "@/lib/queue/drive-sync";
import { requireUser } from "@/lib/session";

type ActionResult<T = object> = (T & { error?: undefined }) | { error: string };

async function run<T extends object>(label: string, action: () => Promise<T>): Promise<ActionResult<T>> {
    try {
        return await action();
    } catch (error) {
        if (error instanceof KnowledgeSourceError) return { error: error.message };
        if (error instanceof GoogleDriveAuthError) return { error: RECONNECT_DRIVE };
        if (error instanceof GoogleDriveApiError && (error.status === 400 || error.status === 404)) {
            return { error: "Dossier introuvable dans Google Drive." };
        }
        console.error(`${label} failed:`, error);
        return { error: "L'opération a échoué, réessayez plus tard." };
    }
}

function checkString(value: unknown): string {
    if (typeof value !== "string" || !value) throw new KnowledgeSourceError("Requête invalide.");
    return value;
}

async function ownSourceId(userId: string, sourceId: unknown): Promise<string> {
    const id = checkString(sourceId);
    if (!(await prisma.knowledgeSource.count({ where: { id, userId } }))) throw new KnowledgeSourceError("Source introuvable.");
    return id;
}

/** What syncing the folder would bring, and the sources it would nest with. Nothing is written. */
export async function previewDriveFolderSource(folderId: string) {
    const user = await requireUser();
    return run("Drive folder preview", async () => ({ preview: await previewDriveFolder(user.id, checkString(folderId)) }));
}

/** Syncs a Drive folder from now on: its first full diff is queued (the source shows as syncing). */
type DriveFolderSourceInput = {
    folderId: string;
    ownerProjectId?: string | null;
    // False: imported once, then paused (the first full diff runs anyway).
    syncEnabled?: boolean;
};

export async function createDriveFolderSource({ folderId, ownerProjectId, syncEnabled = true }: DriveFolderSourceInput) {
    const user = await requireUser();
    return run("Drive folder source creation", async () => {
        const source = await createSource(user.id, {
            folderId: checkString(folderId),
            ownerProjectId: ownerProjectId == null ? null : checkString(ownerProjectId),
            syncEnabled: syncEnabled !== false,
        });
        await enqueueFullSync(source.id);
        return { source: { id: source.id, name: source.name } };
    });
}

/** "Synchroniser maintenant": a full diff of the source, queued. */
export async function syncKnowledgeSourceNow(sourceId: string) {
    const user = await requireUser();
    return run("Knowledge source sync", async () => {
        await enqueueFullSync(await ownSourceId(user.id, sourceId));
        return {};
    });
}

/** Pauses or resumes a source's sync; resumed, it gets a full diff for the changes missed meanwhile. */
export async function setKnowledgeSourceSyncEnabled(sourceId: string, enabled: boolean) {
    const user = await requireUser();
    return run("Knowledge source sync toggle", async () => {
        const id = await ownSourceId(user.id, sourceId);
        await prisma.knowledgeSource.update({ where: { id }, data: { syncEnabled: enabled === true } });
        if (enabled === true) await enqueueFullSync(id);
        return {};
    });
}

/**
 * Removes a source. Its documents go to the source around it if any, else they stay unsynced (keepDocuments) or are
 * deleted.
 */
export async function removeKnowledgeSource(sourceId: string, { keepDocuments }: { keepDocuments: boolean }) {
    const user = await requireUser();
    return run("Knowledge source removal", async () => {
        const result = await removeSource(user.id, checkString(sourceId), { keepDocuments: keepDocuments === true });
        if (result.enclosingSourceId) await enqueueFullSync(result.enclosingSourceId);
        return result;
    });
}

/** The removals held by a safety stop are confirmed: those documents are deleted. */
export async function confirmPendingRemoval(sourceId: string) {
    const user = await requireUser();
    return run("Pending removal confirmation", async () => ({ removed: await confirmRemoval(user.id, checkString(sourceId)) }));
}

/** The removals held by a safety stop are refused: the documents stay with the source. */
export async function dismissPendingRemoval(sourceId: string) {
    const user = await requireUser();
    return run("Pending removal dismissal", async () => {
        await dismissRemoval(user.id, checkString(sourceId));
        return {};
    });
}
