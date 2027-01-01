"use client";

// Picking the Drive folder to sync: the Drive browsing of the import dialog, then a preview of what the folder brings
// (previewDriveFolderSource), and a confirmation when it nests with another source.

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Folder } from "lucide-react";
import { toast } from "sonner";

import { DriveBrowserNav } from "@/components/documents/GoogleDriveImportDialog";
import { useDriveBrowser } from "@/components/documents/useDriveBrowser";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { TruncatedText } from "@/components/ui/truncated-text";
import type { DriveItem } from "@/lib/google-drive/client";
import { createDriveFolderSource, previewDriveFolderSource } from "@/lib/mutations/knowledge-source";
import { cn } from "@/lib/utils";

import { numberFormat } from "./SourceControls";

type Preview = Extract<Awaited<ReturnType<typeof previewDriveFolderSource>>, { preview: unknown }>["preview"];

type PreviewState =
    | { status: "loading"; folder: DriveItem }
    | { status: "ready"; folder: DriveItem; preview: Preview }
    | { status: "error"; folder: DriveItem; error: string };

const LIBRARY = "LIBRARY";

export function DriveFolderDialog({ open, onOpenChange, projects }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projects: { id: string; name: string }[];
}) {
    const router = useRouter();
    const browser = useDriveBrowser(open);
    const { connection, items, loading, error, nextPageToken, path, loadFolder } = browser;
    const [picked, setPicked] = useState<PreviewState | null>(null);
    const [follow, setFollow] = useState(true);
    const [destination, setDestination] = useState(LIBRARY);
    // The nesting confirmation (component H) is showing.
    const [confirming, setConfirming] = useState(false);
    const [creating, startCreating] = useTransition();
    // Only the preview of the folder picked last is shown.
    const latestPick = useRef<string | null>(null);

    function handleOpenChange(value: boolean) {
        onOpenChange(value);
        if (!value) {
            browser.reset();
            setPicked(null);
            setConfirming(false);
            setFollow(true);
            setDestination(LIBRARY);
            latestPick.current = null;
        }
    }

    async function pick(folder: DriveItem) {
        latestPick.current = folder.id;
        setConfirming(false);
        setPicked({ status: "loading", folder });
        const result = await previewDriveFolderSource(folder.id);
        if (latestPick.current !== folder.id) return;
        setPicked(result.error !== undefined
            ? { status: "error", folder, error: result.error }
            : { status: "ready", folder, preview: result.preview });
    }

    function create(preview: Preview, folder: DriveItem) {
        startCreating(async () => {
            const result = await createDriveFolderSource({
                folderId: folder.id,
                ownerProjectId: destination === LIBRARY ? null : destination,
                syncEnabled: follow,
            });
            if (result.error !== undefined) {
                toast.error(result.error);
                return;
            }
            toast.success(`« ${preview.name} » se synchronise`);
            handleOpenChange(false);
            router.refresh();
        });
    }

    const folders = items.filter((item) => item.isFolder);
    const ready = picked?.status === "ready" ? picked : null;

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent
                className={cn(
                    "max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0 sm:max-w-4xl",
                    // A bottom sheet on a phone.
                    "max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-h-[92dvh] max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-t-3xl max-sm:rounded-b-none",
                )}
            >
                <span aria-hidden className="mx-auto mt-2 h-1 w-10 rounded-full bg-input sm:hidden" />
                <div className="grid md:grid-cols-[minmax(0,11fr)_minmax(0,9fr)]">
                    <div className="flex min-w-0 flex-col gap-3 p-4 md:border-r">
                        <DialogHeader>
                            <DialogTitle className="font-heading text-lg font-semibold">Synchroniser un dossier Drive</DialogTitle>
                            <DialogDescription>
                                Choisissez un dossier : l&apos;aperçu dit ce qui sera rattaché et ce qui sera indexé. Les fichiers restent dans Drive.
                            </DialogDescription>
                        </DialogHeader>

                        {connection === undefined ? (
                            <div className="flex justify-center py-10"><Spinner className="size-6 text-muted-foreground" /></div>
                        ) : !connection.connected ? (
                            <div className="flex flex-col items-center gap-3 py-8 text-center">
                                <p className="text-sm text-muted-foreground">Connectez votre compte Google pour parcourir votre Drive.</p>
                                <Button asChild size="lg"><a href="/api/google-drive/auth">Se connecter à Google Drive</a></Button>
                            </div>
                        ) : (
                            <>
                                <DriveBrowserNav browser={browser} />
                                <ul aria-label="Dossiers" className="flex max-h-[40dvh] min-h-32 flex-col gap-0.5 overflow-y-auto md:max-h-[50dvh]">
                                    {folders.map((folder) => {
                                        const selected = picked?.folder.id === folder.id;
                                        return (
                                            <li key={folder.id} className={cn("flex items-center rounded-lg", selected ? "bg-signal/30" : "hover:bg-muted")}>
                                                <button
                                                    type="button"
                                                    aria-pressed={selected}
                                                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                    onClick={() => void pick(folder)}
                                                >
                                                    <Folder aria-hidden className="size-4 shrink-0" />
                                                    <TruncatedText>{folder.name}</TruncatedText>
                                                </button>
                                                <Button
                                                    variant="ghost"
                                                    size="icon-lg"
                                                    aria-label={`Ouvrir « ${folder.name} »`}
                                                    disabled={loading}
                                                    onClick={() => loadFolder([...path, { id: folder.id, name: folder.name }])}
                                                >
                                                    <ChevronRight />
                                                </Button>
                                            </li>
                                        );
                                    })}
                                    {!loading && folders.length === 0 && !error && (
                                        <li className="py-6 text-center text-sm text-muted-foreground">Aucun sous-dossier ici.</li>
                                    )}
                                    {loading && <li className="flex justify-center py-4"><Spinner className="text-muted-foreground" /></li>}
                                    {nextPageToken && !loading && (
                                        <li>
                                            <Button variant="ghost" size="sm" className="w-full" onClick={() => loadFolder(path, nextPageToken)}>Charger plus</Button>
                                        </li>
                                    )}
                                </ul>
                            </>
                        )}

                        {error && (
                            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>
                        )}
                    </div>

                    <section aria-label="Aperçu" aria-live="polite" className="flex min-w-0 flex-col gap-3 border-t bg-background p-4 md:border-t-0">
                        <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Aperçu</h3>
                        {!picked && <p className="text-sm text-muted-foreground">Choisissez un dossier dans la liste.</p>}
                        {picked?.status === "loading" && (
                            <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Lecture de « {picked.folder.name} »…</p>
                        )}
                        {picked?.status === "error" && <p role="alert" className="text-sm text-destructive">{picked.error}</p>}

                        {ready && (confirming
                            ? <NestingConfirmation preview={ready.preview} />
                            : <PreviewFigures preview={ready.preview} />)}

                        {ready && !ready.preview.alreadySynced && !confirming && (
                            <>
                                <div className="flex items-center gap-2">
                                    <Checkbox id="drive-folder-follow" checked={follow} onCheckedChange={(checked) => setFollow(checked === true)} />
                                    <Label htmlFor="drive-folder-follow" className="text-sm font-normal">Suivre les changements en continu</Label>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <Label htmlFor="drive-folder-destination" className="text-sm font-normal">Pour</Label>
                                    <Select value={destination} onValueChange={setDestination}>
                                        <SelectTrigger id="drive-folder-destination" className="w-full">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value={LIBRARY}>Ma bibliothèque</SelectItem>
                                            {projects.map((project) => (
                                                <SelectItem key={project.id} value={project.id}>Projet « {project.name} »</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </>
                        )}

                        <DialogFooter className="mt-auto pt-2">
                            <Button variant="outline" size="lg" onClick={() => (confirming ? setConfirming(false) : handleOpenChange(false))}>
                                Annuler
                            </Button>
                            <Button
                                size="lg"
                                disabled={!ready || !!ready.preview.alreadySynced || creating}
                                onClick={() => {
                                    if (!ready) return;
                                    if (ready.preview.nested.length > 0 && !confirming) setConfirming(true);
                                    else create(ready.preview, ready.folder);
                                }}
                            >
                                {confirming && ready ? `Synchroniser « ${ready.preview.name} »` : "Synchroniser ce dossier"}
                            </Button>
                        </DialogFooter>
                    </section>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function PreviewFigures({ preview }: { preview: Preview }) {
    const row = (label: string, value: number, muted = false) => (
        <li className={cn("flex justify-between gap-3", muted && "text-muted-foreground")}>
            <span>{label}</span>
            <strong className={cn("tabular-nums", muted ? "font-normal" : "font-semibold")}>{numberFormat.format(value)}</strong>
        </li>
    );

    return (
        <>
            <p className="text-base font-semibold break-words">{preview.name}</p>
            <ul className="flex flex-col gap-2 text-sm">
                {row("Dossiers et sous-dossiers", preview.folderCount + 1)}
                {row("Fichiers lisibles", preview.fileCount)}
                {row("Déjà dans la base, rattachés sans relecture", preview.alreadyInBase)}
                {row("Nouveaux, à indexer", preview.newCount)}
                {row("Non pris en charge (vidéos, raccourcis…)", preview.unsupportedCount, true)}
            </ul>
            {preview.alreadySynced && (
                <p className="rounded-lg bg-muted p-3 text-sm">
                    Ce dossier est déjà synchronisé.{" "}
                    <Link href={`/knowledgebase/${preview.alreadySynced.id}`} className="font-medium underline underline-offset-2">Voir la source</Link>
                </p>
            )}
        </>
    );
}

/** A folder containing a source, or inside one: both stay, each file followed once, by the deepest source. */
function NestingConfirmation({ preview }: { preview: Preview }) {
    const inside = preview.nested.find((nested) => nested.kind === "inside");
    const contained = preview.nested.filter((nested) => nested.kind === "contains");

    return (
        <div className="flex flex-col gap-3 text-sm">
            {inside ? (
                <>
                    <p className="text-base font-semibold">Déjà suivi par « {inside.source.name} » : en faire une source à part ?</p>
                    <p className="leading-relaxed text-muted-foreground">
                        « {preview.name} » devient une source à part. Ses fichiers ne sont ni relus ni synchronisés deux fois : elle les
                        suit, « {inside.source.name} » suit le reste. Retirer l&apos;une des deux laisse ses documents à l&apos;autre.
                    </p>
                </>
            ) : (
                <>
                    <p className="text-base font-semibold">
                        « {preview.name} » contient déjà {contained.length > 1 ? `${contained.length} sources` : "une source"}
                    </p>
                    <ul className="flex flex-col gap-1.5">
                        {contained.map(({ source }) => (
                            <li key={source.id} className="flex items-center gap-2.5 rounded-lg bg-muted px-3 py-2">
                                <Folder aria-hidden className="size-4 shrink-0" />
                                <span><strong>{preview.name}</strong> / … / <strong>{source.name}</strong></span>
                            </li>
                        ))}
                    </ul>
                    <p className="leading-relaxed text-muted-foreground">
                        {contained.length > 1 ? "Elles restent des sources à part" : "Elle reste une source à part"}, avec ses projets. Ses documents
                        ne sont ni relus ni synchronisés deux fois : « {preview.name} » les montre, et n&apos;indexe que le reste.
                    </p>
                </>
            )}
        </div>
    );
}
