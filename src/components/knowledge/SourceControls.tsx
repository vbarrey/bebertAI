"use client";

// What the sources page and a source's page share: the state pill, the actions of a Drive source (its primary action,
// its "…" menu, its removal) and the Drive disconnected banner.

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, MoreHorizontal, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { removeKnowledgeSource, setKnowledgeSourceSyncEnabled, syncKnowledgeSourceNow } from "@/lib/mutations/knowledge-source";
import { sourcePill, type SourceTone } from "@/lib/knowledge/status";
import type { KnowledgeSourceSummary } from "@/lib/queries/knowledge-source";
import { cn } from "@/lib/utils";

export const numberFormat = new Intl.NumberFormat("fr-FR");

export type DriveSource = Pick<
    KnowledgeSourceSummary,
    "id" | "name" | "driveFolderId" | "syncEnabled" | "state" | "syncError" | "pendingRemoval" | "lastSyncedAt" | "counts"
>;

const TONES: Record<SourceTone, string> = {
    ok: "bg-success-muted text-success",
    busy: "bg-signal/30 text-foreground",
    bad: "bg-destructive/10 text-destructive",
    quiet: "bg-muted text-muted-foreground",
};

export function StatePill({ tone, label }: { tone: SourceTone; label: string }) {
    return (
        <span suppressHydrationWarning className={cn("inline-flex items-center gap-1.5 self-start rounded-full px-2.5 py-0.5 text-xs font-semibold", TONES[tone])}>
            <span aria-hidden className="size-1.5 rounded-full bg-current" />
            {label}
        </span>
    );
}

export const driveFolderUrl = (driveFolderId: string) => `https://drive.google.com/drive/folders/${driveFolderId}`;

/** Runs a source action: its error in a toast, else the page rendered again. */
export function useSourceAction() {
    const router = useRouter();
    const [pending, startTransition] = useTransition();

    function run(action: () => Promise<{ error?: string }>, success?: string, after?: () => void) {
        startTransition(async () => {
            const result = await action();
            if (result.error) {
                toast.error(result.error);
                return;
            }
            if (success) toast.success(success);
            after?.();
            router.refresh();
        });
    }

    return { pending, run };
}

/** The main action of a Drive source, by its state: synchronise, resume, reconnect, or see what stopped it. */
export function SourcePrimaryAction({ source, className }: { source: DriveSource; className?: string }) {
    const { pending, run } = useSourceAction();
    const pill = sourcePill(source);

    if (pill.kind === "reconnect") {
        return (
            <Button asChild variant="outline" size="lg" className={className}>
                <a href="/api/google-drive/auth">Reconnecter</a>
            </Button>
        );
    }

    if (pill.kind === "paused") {
        return (
            <Button variant="outline" size="lg" className={className} disabled={pending}
                onClick={() => run(() => setKnowledgeSourceSyncEnabled(source.id, true), `« ${source.name} » reprend sa synchronisation`)}>
                Reprendre
            </Button>
        );
    }

    if (pill.kind === "stopped" || pill.kind === "syncing") {
        return (
            <Button asChild variant="outline" size="lg" className={className}>
                <Link href={`/knowledgebase/${source.id}`}>Voir</Link>
            </Button>
        );
    }

    return (
        <Button variant="outline" size="lg" className={className} disabled={pending}
            onClick={() => run(() => syncKnowledgeSourceNow(source.id), `Synchronisation de « ${source.name} » demandée`)}>
            Synchroniser
        </Button>
    );
}

/** The "…" of a Drive source: everything but its primary action. */
export function SourceMenu({ source, onRemoved }: { source: DriveSource; onRemoved?: () => void }) {
    const { pending, run } = useSourceAction();
    const [removing, setRemoving] = useState(false);

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="icon-lg" aria-label={`Autres actions pour ${source.name}`} disabled={pending}>
                        <MoreHorizontal />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuItem
                        disabled={source.state === "syncing"}
                        onSelect={() => run(() => syncKnowledgeSourceNow(source.id), `Synchronisation de « ${source.name} » demandée`)}
                    >
                        Synchroniser maintenant
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        onSelect={() => run(
                            () => setKnowledgeSourceSyncEnabled(source.id, !source.syncEnabled),
                            source.syncEnabled ? `« ${source.name} » est en pause` : `« ${source.name} » reprend sa synchronisation`,
                        )}
                    >
                        {source.syncEnabled ? "Mettre en pause" : "Reprendre"}
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                        <a href={driveFolderUrl(source.driveFolderId)} target="_blank" rel="noreferrer" className="justify-between">
                            Ouvrir dans Drive
                            <ExternalLink aria-hidden className="text-muted-foreground" />
                        </a>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(true)}>
                        Retirer la source…
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            <RemoveSourceDialog source={source} open={removing} onOpenChange={setRemoving} onRemoved={onRemoved} />
        </>
    );
}

/** Removing a source: nothing changes in Drive, its documents stay (unsynced) or are deleted. */
function RemoveSourceDialog({ source, open, onOpenChange, onRemoved }: {
    source: DriveSource;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onRemoved?: () => void;
}) {
    const [keepDocuments, setKeepDocuments] = useState(true);
    const { pending, run } = useSourceAction();
    const count = numberFormat.format(source.counts.documents);

    const choice = (keep: boolean, title: string, text: string) => (
        <label className={cn(
            "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm leading-snug",
            keepDocuments === keep ? "border-foreground" : "border-border",
        )}>
            <input
                type="radio"
                name="remove-source"
                className="mt-0.5 accent-foreground"
                checked={keepDocuments === keep}
                onChange={() => setKeepDocuments(keep)}
            />
            <span>
                <strong className="font-semibold">{title}</strong>
                <br />
                <span className="text-muted-foreground">{text}</span>
            </span>
        </label>
    );

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="text-base font-semibold">Retirer « {source.name} » ?</DialogTitle>
                    <DialogDescription>Rien n&apos;est touché dans Drive. Choisissez ce que deviennent ses documents ici.</DialogDescription>
                </DialogHeader>
                <fieldset className="flex flex-col gap-2">
                    <legend className="sr-only">Ses documents</legend>
                    {choice(true, `Garder les ${count} documents`, "Ils restent cherchables, dans « Ajouts manuels », sans plus suivre Drive.")}
                    {choice(false, "Les supprimer de la base", "Extraits et vecteurs effacés. Bebert ne pourra plus les citer.")}
                </fieldset>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>Annuler</Button>
                    <Button
                        variant={keepDocuments ? "default" : "destructive"}
                        disabled={pending}
                        onClick={() => run(
                            () => removeKnowledgeSource(source.id, { keepDocuments }),
                            `« ${source.name} » retirée`,
                            () => { onOpenChange(false); onRemoved?.(); },
                        )}
                    >
                        Retirer la source
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** At the top of the base when Drive no longer answers for some sources. */
export function DriveReconnectBanner({ count }: { count: number }) {
    return (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/10 px-4 py-3.5">
            <TriangleAlert aria-hidden className="mt-0.5 size-5 shrink-0 text-destructive" />
            <div className="flex flex-col gap-2">
                <p className="text-sm font-semibold text-destructive">
                    {count > 1
                        ? `Drive déconnecté : ${count} sources ne se mettent plus à jour`
                        : "Drive déconnecté : une source ne se met plus à jour"}
                </p>
                <p className="text-sm text-muted-foreground">Leurs documents restent cherchables, tels qu&apos;à la dernière synchronisation.</p>
                <Button asChild size="sm" className="self-start">
                    <a href="/api/google-drive/auth">Reconnecter Google Drive</a>
                </Button>
            </div>
        </div>
    );
}
