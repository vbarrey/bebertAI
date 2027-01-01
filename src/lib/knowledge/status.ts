// How a knowledge source reads on the "Base de connaissance" page: its state pill, its last report, how long ago. No
// I/O: shared by the sync engine (its messages) and the browser.

import { formatDistanceStrict } from "date-fns";
import { fr } from "date-fns/locale";

import type { PendingRemoval, SyncReport } from "./sync";

export const RECONNECT_DRIVE = "Reconnectez Google Drive";
export const FOLDER_GONE = "Dossier introuvable ou partage retiré";

export type SourceTone = "ok" | "busy" | "bad" | "quiet";
export type SourcePillKind = "ok" | "syncing" | "reconnect" | "paused" | "stopped";

type SourceStatusInput = {
    state: "syncing" | "ok" | "error" | "paused";
    syncError: string | null;
    pendingRemoval: PendingRemoval | null;
    lastSyncedAt: Date | null;
};

/** "il y a 12 minutes", "à l'instant" under a minute. */
export function timeAgo(date: Date, now = new Date()): string {
    if (now.getTime() - date.getTime() < 60_000) return "à l'instant";
    return formatDistanceStrict(date, now, { locale: fr, addSuffix: true });
}

export function hasPendingRemoval(source: Pick<SourceStatusInput, "pendingRemoval">): boolean {
    return (source.pendingRemoval?.pending.length ?? 0) > 0;
}

export function needsDriveReconnect(source: Pick<SourceStatusInput, "state" | "syncError">): boolean {
    return source.state === "error" && source.syncError === RECONNECT_DRIVE;
}

/**
 * The state pill of a Drive source. A safety stop comes first (it waits for the user), then the pause, a sync under
 * way, the Drive connection, any other error.
 */
export function sourcePill(source: SourceStatusInput, now = new Date()): { kind: SourcePillKind; label: string; tone: SourceTone } {
    if (hasPendingRemoval(source)) return { kind: "stopped", label: "Synchronisation arrêtée", tone: "bad" };
    if (source.state === "paused") return { kind: "paused", label: "En pause", tone: "quiet" };
    if (source.state === "syncing") return { kind: "syncing", label: "Synchronisation en cours", tone: "busy" };
    if (needsDriveReconnect(source)) return { kind: "reconnect", label: "Reconnexion Drive requise", tone: "bad" };
    if (source.state === "error") return { kind: "stopped", label: "Synchronisation arrêtée", tone: "bad" };
    return {
        kind: "ok",
        label: source.lastSyncedAt ? `Synchronisé ${timeAgo(source.lastSyncedAt, now)}` : "Jamais synchronisé",
        tone: "ok",
    };
}

/** "+12 · 3 modifiés · 1 retiré", "Aucun changement" when nothing moved. */
export function reportLine(report: SyncReport): string {
    const parts: string[] = [];
    if (report.added) parts.push(`+${report.added}`);
    if (report.updated) parts.push(`${report.updated} modifié${report.updated > 1 ? "s" : ""}`);
    if (report.moved) parts.push(`${report.moved} déplacé${report.moved > 1 ? "s" : ""}`);
    if (report.removed) parts.push(`${report.removed} retiré${report.removed > 1 ? "s" : ""}`);
    if (report.errors) parts.push(`${report.errors} en erreur`);
    return parts.length > 0 ? parts.join(" · ") : "Aucun changement";
}

/** The line under the pill: the error when there is one, else the last report. */
export function sourceReportLine(source: SourceStatusInput & { lastSyncReport: SyncReport | null }): string | null {
    if (source.state === "syncing") return source.lastSyncReport ? null : "Premier passage en cours";
    if (source.syncError && source.state !== "paused") return source.syncError;
    return source.lastSyncReport ? `Dernière synchro : ${reportLine(source.lastSyncReport)}` : null;
}

type TreeFolder = { driveFolderId: string; parentDriveFolderId: string | null; path: string; documentCount: number };

/**
 * The folders of a source in reading order (each folder followed by its subfolders, by name), with their depth, their
 * name and the documents of their whole subtree.
 */
export function folderTree<T extends TreeFolder>(folders: T[]): (T & { depth: number; name: string; total: number })[] {
    const ids = new Set(folders.map((folder) => folder.driveFolderId));
    const children = new Map<string | null, T[]>();
    for (const folder of folders) {
        const parent = folder.parentDriveFolderId && ids.has(folder.parentDriveFolderId) ? folder.parentDriveFolderId : null;
        children.set(parent, [...(children.get(parent) ?? []), folder]);
    }

    const rows: (T & { depth: number; name: string; total: number })[] = [];
    const visit = (folder: T, depth: number): number => {
        const row = { ...folder, depth, name: folder.path.split("/").pop() ?? "", total: folder.documentCount };
        rows.push(row);
        const sorted = [...(children.get(folder.driveFolderId) ?? [])].sort((a, b) => a.path.localeCompare(b.path, "fr", { numeric: true }));
        for (const child of sorted) row.total += visit(child, depth + 1);
        return row.total;
    };
    for (const root of children.get(null) ?? []) visit(root, 0);
    return rows;
}
