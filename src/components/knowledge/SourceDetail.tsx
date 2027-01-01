"use client";

// One source of the base: its state and actions, its folders and last sync (Drive sources), its documents.

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format, isToday } from "date-fns";
import { fr } from "date-fns/locale";
import { ExternalLink, Folder, MessageSquare, TriangleAlert, UploadCloud, X } from "lucide-react";
import { toast } from "sonner";

import { DocumentBrowser, knowledgeStatusOptions } from "@/components/documents/DocumentBrowser";
import { ReadingRefresh } from "@/components/home/HomeImport";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { TruncatedText } from "@/components/ui/truncated-text";
import { confirmPendingRemoval, dismissPendingRemoval } from "@/lib/mutations/knowledge-source";
import { folderTree, hasPendingRemoval, needsDriveReconnect, reportLine, sourcePill } from "@/lib/knowledge/status";
import type { KnowledgeSourceCounts, KnowledgeSourceDetail } from "@/lib/queries/knowledge-source";
import { cn } from "@/lib/utils";

import { useAddSource } from "./AddSource";
import {
    DriveReconnectBanner,
    driveFolderUrl,
    numberFormat,
    SourceMenu,
    SourcePrimaryAction,
    StatePill,
    useSourceAction,
} from "./SourceControls";

type Project = { id: string; name: string };

type Props =
    | { kind: "drive"; source: KnowledgeSourceDetail; projects: Project[] }
    | { kind: "manual" | "conversations"; counts: KnowledgeSourceCounts; projects: Project[] };

const COMPUTED = {
    manual: { name: "Ajouts manuels", where: "Fichiers de l'appareil et exports .bebert", source: "MANUAL", icon: UploadCloud },
    conversations: { name: "Depuis les conversations", where: "Pièces jointes gardées dans la bibliothèque ou un projet", source: "CONVERSATIONS", icon: MessageSquare },
} as const;

function syncDate(date: Date) {
    return isToday(date) ? `Aujourd'hui, ${format(date, "HH:mm")}` : format(date, "d MMM yyyy, HH:mm", { locale: fr });
}

function countsLine(counts: KnowledgeSourceCounts) {
    return [
        `${numberFormat.format(counts.documents)} documents`,
        `${numberFormat.format(counts.indexed)} indexés`,
        counts.empty > 0 ? `${numberFormat.format(counts.empty)} pages vides` : null,
    ].filter(Boolean).join(" · ");
}

export function SourceDetail(props: Props) {
    const { projects } = props;
    const router = useRouter();
    const add = useAddSource({ projects });
    // The folder shown: its documents' sourcePath, "" for the whole source.
    const [folder, setFolder] = useState("");
    // Only the documents a safety stop holds.
    const [pendingOnly, setPendingOnly] = useState(false);

    const drive = props.kind === "drive" ? props.source : null;
    const computed = props.kind === "drive" ? null : COMPUTED[props.kind];
    const name = drive?.name ?? computed!.name;
    const counts = drive?.counts ?? (props.kind === "drive" ? null : props.counts)!;
    const pill = drive
        ? sourcePill(drive)
        : counts.inProgress > 0 ? { tone: "busy" as const, label: "Indexation en cours" } : { tone: "quiet" as const, label: "À jour" };
    const project = drive?.ownerProjectId && projects.find(({ id }) => id === drive.ownerProjectId);
    const Icon = computed?.icon;

    return (
        <div className="mx-auto flex max-w-7xl flex-col gap-5 px-4 py-6 sm:px-6 md:py-8">
            {drive && <ReadingRefresh reading={drive.state === "syncing"} />}

            <nav aria-label="Fil d'Ariane" className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                <Link href="/knowledgebase" className="shrink-0 underline-offset-4 hover:underline">Base de connaissance</Link>
                <span aria-hidden>/</span>
                <span aria-current="page" className="min-w-0"><TruncatedText>{name}</TruncatedText></span>
            </nav>

            {drive && needsDriveReconnect(drive) && <DriveReconnectBanner count={1} />}

            <header className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex min-w-0 items-start gap-3.5">
                    <span aria-hidden className={cn("flex size-12 shrink-0 items-center justify-center rounded-xl", drive ? "bg-signal/30" : "bg-muted")}>
                        {drive
                            ? <Image src="/icons/google-drive.svg" alt="" width={24} height={24} className="size-6" />
                            : Icon && <Icon className="size-6" />}
                    </span>
                    <div className="flex min-w-0 flex-col gap-1.5">
                        <h1 className="font-heading text-xl font-semibold break-words sm:text-2xl">{name}</h1>
                        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-sm text-muted-foreground">
                            <StatePill tone={pill.tone} label={pill.label} />
                            <span>
                                {drive
                                    ? ["Drive", drive.syncEnabled ? "suivi en continu" : "synchronisation en pause", project ? `projet « ${project.name} »` : "bibliothèque"].join(" · ")
                                    : computed!.where}
                            </span>
                            <span>{countsLine(counts)}</span>
                        </div>
                    </div>
                </div>
                <div className="flex flex-wrap gap-2">
                    {drive && (
                        <>
                            <SourcePrimaryAction source={drive} />
                            <Button asChild variant="outline" size="lg">
                                <a href={driveFolderUrl(drive.driveFolderId)} target="_blank" rel="noreferrer">
                                    Ouvrir dans Drive
                                    <ExternalLink data-icon="inline-end" aria-hidden />
                                </a>
                            </Button>
                            <SourceMenu source={drive} onRemoved={() => router.push("/knowledgebase")} />
                        </>
                    )}
                    {props.kind === "manual" && <Button size="lg" onClick={() => add.open("local")}>Ajouter des fichiers</Button>}
                </div>
            </header>

            {drive && hasPendingRemoval(drive) && (
                <SafetyStop source={drive} onShow={() => { setFolder(""); setPendingOnly(true); }} />
            )}

            <div className="flex flex-wrap items-start gap-5">
                {drive && (
                    <aside aria-label="Dossiers et synchronisations" className="flex w-full flex-col gap-3.5 md:w-72 md:shrink-0">
                        <FolderTree source={drive} folder={folder} onFolder={(path) => { setFolder(path); setPendingOnly(false); }} />
                        <SyncHistory source={drive} />
                    </aside>
                )}

                <section aria-label="Documents de la source" className="flex min-w-0 flex-[999_1_30rem] flex-col gap-3">
                    {pendingOnly && (
                        <p className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="font-medium">Documents disparus de Drive, en attente de votre décision</span>
                            <Button variant="ghost" size="sm" onClick={() => setPendingOnly(false)}>
                                <X data-icon="inline-start" aria-hidden />
                                Tout afficher
                            </Button>
                        </p>
                    )}
                    <DocumentBrowser
                        scope={{ source: drive?.id ?? computed!.source, folder, pending: pendingOnly }}
                        searchPlaceholder={drive ? "Chercher dans ce dossier" : "Chercher un document"}
                        statusOptions={knowledgeStatusOptions(counts)}
                        projects={projects}
                        version={drive ?? counts}
                    />
                    {drive && (
                        <p className="text-xs text-muted-foreground">
                            Les fichiers ajoutés, modifiés ou retirés dans ce dossier Drive le sont ici à la prochaine synchronisation. Rien ne
                            s&apos;importe à la main.
                        </p>
                    )}
                </section>
            </div>

            {add.dialogs}
        </div>
    );
}

function FolderTree({ source, folder, onFolder }: { source: KnowledgeSourceDetail; folder: string; onFolder: (path: string) => void }) {
    const rows = folderTree(source.folders);

    return (
        <nav aria-label="Dossiers" className="max-h-[50dvh] overflow-y-auto rounded-2xl border bg-card p-2">
            <ul className="flex flex-col">
                {rows.map((row) => {
                    // The root: the whole source, no filter.
                    const path = row.depth === 0 ? "" : row.sourcePath ?? "";
                    const selected = folder === path;
                    return (
                        <li key={row.driveFolderId}>
                            <button
                                type="button"
                                aria-pressed={selected}
                                onClick={() => onFolder(path)}
                                style={{ paddingLeft: `${0.5 + Math.min(row.depth, 6) * 1}rem` }}
                                className={cn(
                                    "flex w-full items-center gap-2 rounded-lg py-1.5 pr-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    selected ? "bg-signal/30 font-semibold" : "hover:bg-muted",
                                )}
                            >
                                <Folder aria-hidden className="size-3.5 shrink-0" />
                                <TruncatedText className="flex-1">{row.depth === 0 ? "Toute la source" : row.name}</TruncatedText>
                                <span className="text-xs text-muted-foreground tabular-nums">
                                    {numberFormat.format(row.depth === 0 ? source.counts.documents : row.total)}
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}

/** What the backend keeps of the syncs: the last pass and its report, the last full diff. */
function SyncHistory({ source }: { source: KnowledgeSourceDetail }) {
    return (
        <section aria-labelledby="sync-history" className="flex flex-col gap-2.5 rounded-2xl border bg-card px-4 py-3.5">
            <h2 id="sync-history" className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Synchronisations</h2>
            {source.state === "syncing" && <p className="text-sm font-semibold">Synchronisation en cours…</p>}
            {source.lastSyncedAt ? (
                <div className="flex flex-col gap-0.5">
                    <span className="text-sm font-semibold">{syncDate(source.lastSyncedAt)}</span>
                    <span className="text-xs text-muted-foreground">
                        {source.lastSyncReport ? reportLine(source.lastSyncReport) : "Dernière vérification"}
                    </span>
                </div>
            ) : (
                source.state !== "syncing" && <p className="text-sm text-muted-foreground">Pas encore synchronisé.</p>
            )}
            {source.lastFullSyncAt && (
                <p className="text-xs text-muted-foreground">Dernier passage complet : {syncDate(source.lastFullSyncAt)}</p>
            )}
        </section>
    );
}

/** A sync that would remove too many documents held them: the user decides. */
function SafetyStop({ source, onShow }: { source: KnowledgeSourceDetail; onShow: () => void }) {
    const { pending, run } = useSourceAction();
    const [confirming, setConfirming] = useState(false);
    const count = source.pendingRemoval?.pending.length ?? 0;
    const share = Math.round((count / Math.max(source.counts.documents, 1)) * 100);
    const documents = `${numberFormat.format(count)} document${count > 1 ? "s" : ""}`;

    return (
        <div role="alert" className="flex flex-col gap-2.5 rounded-2xl border border-destructive/30 bg-destructive/10 p-4">
            <p className="flex items-start gap-2.5 text-base font-semibold text-destructive">
                <TriangleAlert aria-hidden className="mt-0.5 size-5 shrink-0" />
                Synchronisation arrêtée
            </p>
            <p className="text-sm leading-relaxed">
                {documents} ({share} %) {count > 1 ? "ont disparu" : "a disparu"} du dossier Drive depuis la dernière fois. Le dossier a
                peut-être été déplacé, ou son partage retiré.
            </p>
            <p className="text-sm text-muted-foreground">Rien n&apos;est retiré de la base sans votre accord.</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <Button size="lg" disabled={pending}
                    onClick={() => run(() => dismissPendingRemoval(source.id), "Les documents sont gardés")}>
                    Garder les documents et réessayer
                </Button>
                <Button variant="outline" size="lg" onClick={onShow}>Voir les {documents}</Button>
                <Button variant="destructive" size="lg" disabled={pending} onClick={() => setConfirming(true)}>Les retirer de la base</Button>
            </div>

            <AlertDialog open={confirming} onOpenChange={setConfirming}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Retirer {documents} de la base ?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Extraits et vecteurs effacés : Bebert ne pourra plus les citer. Rien n&apos;est touché dans Drive.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Annuler</AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            onClick={() => run(async () => {
                                const result = await confirmPendingRemoval(source.id);
                                if (result.error === undefined) toast.success(`${numberFormat.format(result.removed)} documents retirés de la base`);
                                return result;
                            })}
                        >
                            Les retirer
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
