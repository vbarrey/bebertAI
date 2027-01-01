import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { folderTree, RECONNECT_DRIVE, reportLine, sourcePill, sourceReportLine, timeAgo } from "./status";

const now = new Date("2027-01-01T12:00:00Z");
const base = { state: "ok" as const, syncError: null, pendingRemoval: null, lastSyncedAt: new Date("2027-01-01T11:48:00Z") };
const report = { added: 12, updated: 3, moved: 0, removed: 1, unchanged: 100, skipped: 0, errors: 0 };

describe("timeAgo", () => {
    it("says how long ago, in French", () => {
        assert.equal(timeAgo(new Date("2027-01-01T11:48:00Z"), now), "il y a 12 minutes");
        assert.equal(timeAgo(new Date("2026-12-30T12:00:00Z"), now), "il y a 2 jours");
        assert.equal(timeAgo(new Date("2027-01-01T11:59:30Z"), now), "à l'instant");
    });
});

describe("sourcePill", () => {
    it("tells when it last synced", () => {
        assert.deepEqual(sourcePill(base, now), { kind: "ok", label: "Synchronisé il y a 12 minutes", tone: "ok" });
        assert.equal(sourcePill({ ...base, lastSyncedAt: null }, now).label, "Jamais synchronisé");
    });

    it("puts a safety stop first, then the pause, a sync, the Drive connection", () => {
        const pendingRemoval = { pending: ["a"], kept: [] };
        assert.equal(sourcePill({ ...base, state: "paused", pendingRemoval }, now).kind, "stopped");
        assert.equal(sourcePill({ ...base, state: "paused", syncError: RECONNECT_DRIVE }, now).kind, "paused");
        assert.equal(sourcePill({ ...base, state: "syncing" }, now).label, "Synchronisation en cours");
        assert.equal(sourcePill({ ...base, state: "error", syncError: RECONNECT_DRIVE }, now).label, "Reconnexion Drive requise");
        assert.equal(sourcePill({ ...base, state: "error", syncError: "Dossier introuvable" }, now).label, "Synchronisation arrêtée");
        // Kept documents only: no stop.
        assert.equal(sourcePill({ ...base, pendingRemoval: { pending: [], kept: ["a"] } }, now).kind, "ok");
    });
});

describe("reportLine", () => {
    it("lists what changed", () => {
        assert.equal(reportLine(report), "+12 · 3 modifiés · 1 retiré");
        assert.equal(reportLine({ ...report, added: 0, updated: 1, removed: 0, moved: 2, errors: 1 }), "1 modifié · 2 déplacés · 1 en erreur");
        assert.equal(reportLine({ ...report, added: 0, updated: 0, removed: 0 }), "Aucun changement");
    });

    it("shows the error before the report, nothing of the last one while the first pass runs", () => {
        assert.equal(sourceReportLine({ ...base, lastSyncReport: report }), "Dernière synchro : +12 · 3 modifiés · 1 retiré");
        assert.equal(sourceReportLine({ ...base, state: "error", syncError: RECONNECT_DRIVE, lastSyncReport: report }), RECONNECT_DRIVE);
        assert.equal(sourceReportLine({ ...base, state: "syncing", lastSyncReport: null }), "Premier passage en cours");
        assert.equal(sourceReportLine({ ...base, lastSyncReport: null }), null);
    });
});

describe("folderTree", () => {
    it("orders each folder before its subfolders and counts their documents", () => {
        const folder = (id: string, parent: string | null, path: string, documentCount: number) =>
            ({ driveFolderId: id, parentDriveFolderId: parent, path, documentCount });
        const rows = folderTree([
            folder("root", null, "", 1),
            folder("b", "root", "B", 0),
            folder("a", "root", "A", 2),
            folder("a10", "a", "A/10 Essais", 3),
            folder("a2", "a", "A/2 Essais", 4),
        ]);

        assert.deepEqual(rows.map((row) => [row.name, row.depth, row.total]), [
            ["", 0, 10],
            ["A", 1, 9],
            ["2 Essais", 2, 4],
            ["10 Essais", 2, 3],
            ["B", 1, 0],
        ]);
    });
});
