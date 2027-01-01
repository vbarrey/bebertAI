/**
 * Turns a Drive folder already imported into a synced source, without reading nor indexing anything: the source and
 * its folder index are created, and the user's documents found in the folder (by Drive file id) are attached to it.
 * It prints what the next sync of the source will do (new files, changed files, files gone).
 * npm run attach:drive-source -- --email user@example.com --folder <Drive folder id> [--project <project id>] [--paused]
 * --paused: the source is created with its sync off, so nothing happens until it is turned on.
 */
import "dotenv/config";
import { parseArgs } from "node:util";

import { createSource, runFullSync } from "@/lib/knowledge/sync-engine";
import { prisma } from "@/lib/prisma";

async function main() {
    const { values } = parseArgs({
        options: {
            email: { type: "string" },
            folder: { type: "string" },
            project: { type: "string" },
            paused: { type: "boolean", default: false },
        },
    });

    if (!values.email || !values.folder) {
        throw new Error("Usage: --email <user email> --folder <Drive folder id> [--project <project id>] [--paused]");
    }

    const user = await prisma.user.findUniqueOrThrow({ where: { email: values.email }, select: { id: true } });
    const existing = await prisma.knowledgeSource.findUnique({
        where: { userId_driveFolderId: { userId: user.id, driveFolderId: values.folder } },
    });
    const source = existing ?? await createSource(user.id, {
        folderId: values.folder,
        ownerProjectId: values.project ?? null,
        syncEnabled: !values.paused,
    });

    const report = await runFullSync(source.id, { attachOnly: true });
    const after = await prisma.knowledgeSource.findUniqueOrThrow({
        where: { id: source.id },
        select: { name: true, syncError: true, _count: { select: { documents: true, folders: true } } },
    });

    if (!report) throw new Error(`Synchronisation impossible : ${after.syncError}`);

    console.log(`Source « ${after.name} » (${source.id}): ${after._count.folders} dossiers, ${after._count.documents} documents rattachés.`);
    console.log(`À la prochaine synchronisation : ${report.added} nouveaux, ${report.updated} modifiés (réindexés), ` +
        `${report.removed} disparus (supprimés), ${report.skipped} doublons ignorés, ${report.errors} erreurs.`);
}

main()
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
