"use client";

// The "Base de connaissance" page: where Bebert's documents come from, one card per source, and a search over all of
// them.

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { MessageSquare, Search, Upload as UploadIcon, UploadCloud } from "lucide-react";

import { DocumentBrowser, knowledgeStatusOptions } from "@/components/documents/DocumentBrowser";
import { ExportDialog } from "@/components/documents/ExportDialog";
import { ReadingRefresh } from "@/components/home/HomeImport";
import { Button } from "@/components/ui/button";
import { TruncatedText } from "@/components/ui/truncated-text";
import { needsDriveReconnect, sourcePill, sourceReportLine, type SourceTone } from "@/lib/knowledge/status";
import type { KnowledgeSourceCounts, KnowledgeSources, KnowledgeSourceSummary } from "@/lib/queries/knowledge-source";

import { AddSourceMenu, useAddSource } from "./AddSource";
import { DriveReconnectBanner, numberFormat, SourceMenu, SourcePrimaryAction, StatePill } from "./SourceControls";

// The search is sent once the user stops typing, not at each letter.
const SEARCH_DELAY_MS = 300;

type Project = { id: string; name: string };

function total(counts: KnowledgeSourceCounts[]): KnowledgeSourceCounts {
    return counts.reduce((sum, count) => ({
        documents: sum.documents + count.documents,
        indexed: sum.indexed + count.indexed,
        inProgress: sum.inProgress + count.inProgress,
        failed: sum.failed + count.failed,
        empty: sum.empty + count.empty,
    }), { documents: 0, indexed: 0, inProgress: 0, failed: 0, empty: 0 });
}

export function KnowledgeBase({ data, projects, googleDriveResult }: {
    data: KnowledgeSources;
    projects: Project[];
    googleDriveResult?: string;
}) {
    const reconnectCount = data.sources.filter(needsDriveReconnect).length;
    const add = useAddSource({ projects, googleDriveResult, reconnecting: reconnectCount > 0 });
    const [exportOpen, setExportOpen] = useState(false);
    const [searchInput, setSearchInput] = useState("");
    const [search, setSearch] = useState("");

    useEffect(() => {
        const timeout = setTimeout(() => setSearch(searchInput.trim()), SEARCH_DELAY_MS);
        return () => clearTimeout(timeout);
    }, [searchInput]);

    const totals = total([...data.sources.map((source) => source.counts), data.manual, data.conversations]);
    const syncing = data.sources.some((source) => source.state === "syncing");

    const figures = [
        { value: totals.documents, label: "documents" },
        { value: totals.indexed, label: "indexés et cherchables" },
        { value: totals.inProgress, label: "en cours d'indexation" },
        { value: totals.failed, label: "en échec" },
    ];

    return (
        <div className="mx-auto flex max-w-6xl flex-col gap-7 px-4 py-6 sm:px-6 md:py-10">
            {/* The cards and figures follow the syncs and the indexing. */}
            <ReadingRefresh reading={syncing || totals.inProgress > 0} />

            {reconnectCount > 0 && <DriveReconnectBanner count={reconnectCount} />}

            <header className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex flex-col gap-1.5">
                    <h1 className="font-heading text-2xl font-semibold sm:text-3xl">Base de connaissance</h1>
                    <p className="text-sm text-muted-foreground sm:text-base">
                        Ce que Bebert sait, et d&apos;où ça vient. Les dossiers Drive se mettent à jour tout seuls.
                    </p>
                </div>
                <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                    <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border bg-card px-2.5 focus-within:ring-2 focus-within:ring-ring/30 sm:w-64 sm:flex-none">
                        <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                        <span className="sr-only">Chercher un document</span>
                        <input
                            type="search"
                            placeholder="Chercher un document…"
                            value={searchInput}
                            onChange={(event) => setSearchInput(event.target.value)}
                            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                        />
                    </label>
                    <Button variant="outline" size="lg" onClick={() => setExportOpen(true)}>
                        <UploadIcon data-icon="inline-start" />
                        Exporter
                    </Button>
                    <AddSourceMenu onPick={add.open} className="max-sm:w-full" />
                </div>
            </header>

            <section aria-label="En résumé" className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {figures.map(({ value, label }) => (
                    <div key={label} className="flex flex-col gap-0.5 rounded-2xl border bg-card px-4 py-3.5">
                        <span className="font-heading text-2xl font-semibold tabular-nums">{numberFormat.format(value)}</span>
                        <span className="text-sm text-muted-foreground">{label}</span>
                    </div>
                ))}
            </section>

            {search ? (
                <section aria-label={`Documents correspondant à « ${search} »`} className="flex flex-col gap-3">
                    <h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Documents · « {search} »</h2>
                    <DocumentBrowser
                        search={search}
                        statusOptions={knowledgeStatusOptions(totals)}
                        projects={projects}
                        version={data}
                    />
                </section>
            ) : (
                <section aria-labelledby="sources-title" className="flex flex-col gap-3">
                    <h2 id="sources-title" className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Sources · {data.sources.length + 2}
                    </h2>
                    {data.sources.map((source) => (
                        <DriveSourceCard key={source.id} source={source} projects={projects} />
                    ))}
                    <ComputedSourceCard
                        href="/knowledgebase/manuels"
                        name="Ajouts manuels"
                        where="Fichiers de l'appareil et exports .bebert"
                        icon={<UploadCloud aria-hidden className="size-5" />}
                        counts={data.manual}
                        action={<Button variant="outline" size="lg" onClick={() => add.open("local")}>Ajouter</Button>}
                    />
                    <ComputedSourceCard
                        href="/knowledgebase/conversations"
                        name="Depuis les conversations"
                        where="Pièces jointes gardées dans la bibliothèque ou un projet"
                        icon={<MessageSquare aria-hidden className="size-5" />}
                        counts={data.conversations}
                        action={<Button asChild variant="outline" size="lg"><Link href="/knowledgebase/conversations">Voir</Link></Button>}
                    />
                </section>
            )}

            {add.dialogs}
            <ExportDialog open={exportOpen} onOpenChange={setExportOpen} projects={projects} documentIds={null} />
        </div>
    );
}

/** The card's frame: icon, name and where, indexing progress, state, actions. */
function SourceCardFrame({ href, name, where, icon, iconClassName, counts, pill, report, actions, alert }: {
    href: string;
    name: string;
    where: string;
    icon: React.ReactNode;
    iconClassName: string;
    counts: KnowledgeSourceCounts;
    pill: { tone: SourceTone; label: string };
    report: string | null;
    actions: React.ReactNode;
    alert?: boolean;
}) {
    const percent = counts.documents > 0 ? Math.round((counts.indexed / counts.documents) * 100) : 0;

    return (
        <article className={`flex flex-wrap items-center gap-x-5 gap-y-4 rounded-2xl border bg-card px-4 py-4 sm:px-5 ${alert ? "border-destructive/40" : ""}`}>
            <span aria-hidden className={`flex size-11 shrink-0 items-center justify-center rounded-xl ${iconClassName}`}>{icon}</span>

            <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
                <Link href={href} className="min-w-0 text-base font-semibold underline-offset-4 hover:underline">
                    <TruncatedText>{name}</TruncatedText>
                </Link>
                <TruncatedText className="text-sm text-muted-foreground">{where}</TruncatedText>
                <div className="mt-1.5 flex items-center gap-2.5">
                    <span aria-hidden className="h-1.5 max-w-64 flex-1 overflow-hidden rounded-full bg-muted">
                        <span className="block h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
                    </span>
                    <span className="text-sm text-muted-foreground tabular-nums">
                        {numberFormat.format(counts.indexed)} / {numberFormat.format(counts.documents)} indexés
                    </span>
                </div>
            </div>

            <div className="flex min-w-0 flex-[0_1_15rem] flex-col gap-1">
                <StatePill {...pill} />
                {report && <span className="text-xs break-words text-muted-foreground">{report}</span>}
            </div>

            <div className="flex shrink-0 gap-1.5">{actions}</div>
        </article>
    );
}

function DriveSourceCard({ source, projects }: { source: KnowledgeSourceSummary; projects: Project[] }) {
    const pill = sourcePill(source);
    const project = source.ownerProjectId && projects.find(({ id }) => id === source.ownerProjectId);
    const where = [
        source.subfolderCount > 0
            ? `Drive · dossier et ${numberFormat.format(source.subfolderCount)} sous-dossier${source.subfolderCount > 1 ? "s" : ""}`
            : "Drive · dossier",
        project ? `projet « ${project.name} »` : null,
    ].filter(Boolean).join(" · ");

    return (
        <SourceCardFrame
            href={`/knowledgebase/${source.id}`}
            name={source.name}
            where={where}
            icon={<Image src="/icons/google-drive.svg" alt="" width={22} height={22} className="size-5.5" />}
            iconClassName="bg-signal/30"
            counts={source.counts}
            pill={pill}
            report={sourceReportLine(source)}
            alert={pill.tone === "bad"}
            actions={<><SourcePrimaryAction source={source} /><SourceMenu source={source} /></>}
        />
    );
}

function ComputedSourceCard({ href, name, where, icon, counts, action }: {
    href: string;
    name: string;
    where: string;
    icon: React.ReactNode;
    counts: KnowledgeSourceCounts;
    action: React.ReactNode;
}) {
    return (
        <SourceCardFrame
            href={href}
            name={name}
            where={where}
            icon={icon}
            iconClassName="bg-muted"
            counts={counts}
            pill={counts.inProgress > 0 ? { tone: "busy", label: "Indexation en cours" } : { tone: "quiet", label: "À jour" }}
            report={counts.failed > 0 ? `${numberFormat.format(counts.failed)} en échec` : null}
            actions={action}
        />
    );
}
