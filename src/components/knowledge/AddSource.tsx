"use client";

// "Ajouter une source": a Drive folder to sync, files of the device, a .bebert export.

import { useEffect, useState } from "react";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { PackageOpen, Plus, Upload } from "lucide-react";
import { toast } from "sonner";

import { BundleImportDialog } from "@/components/documents/BundleImportDialog";
import { ImportQueuePanel } from "@/components/documents/ImportQueuePanel";
import { LocalDocumentImportDialog } from "@/components/documents/LocalDocumentImportDialog";
import { useImportQueue } from "@/components/documents/useImportQueue";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

import { DriveFolderDialog } from "./DriveFolderDialog";

type AddKind = "drive" | "local" | "bundle";

const KINDS: { kind: AddKind; name: string; text: string; icon: React.ReactNode }[] = [
    {
        kind: "drive",
        name: "Dossier Google Drive",
        text: "Synchronisé : il suit ses ajouts, modifications et suppressions.",
        icon: <Image src="/icons/google-drive.svg" alt="" width={16} height={16} className="size-4" />,
    },
    { kind: "local", name: "Fichiers de l'appareil", text: "Ajout ponctuel, dans « Ajouts manuels ».", icon: <Upload aria-hidden className="size-4" /> },
    { kind: "bundle", name: "Export .bebert", text: "Des documents déjà indexés ailleurs.", icon: <PackageOpen aria-hidden className="size-4" /> },
];

/**
 * The dialogs to add a source, opened by `open`, and the import queue they share (it goes on once they are closed).
 * `googleDriveResult`: back from the Google consent screen, "connected" reopens the Drive folder dialog unless the
 * connection was made again for the sources that lost it.
 */
export function useAddSource({ projects, googleDriveResult, reconnecting = false }: {
    projects: { id: string; name: string }[];
    googleDriveResult?: string;
    reconnecting?: boolean;
}) {
    const router = useRouter();
    const pathname = usePathname();
    const [open, setOpen] = useState<AddKind | null>(googleDriveResult === "connected" && !reconnecting ? "drive" : null);
    const queue = useImportQueue({ addDocuments: () => router.refresh(), onIndexingStarted: () => router.refresh() });

    // The result is shown once: dropped from the URL through the router (history.replaceState alone is undone by
    // Next.js), so a reload does not show it again.
    useEffect(() => {
        if (!googleDriveResult) return;

        router.replace(pathname, { scroll: false });

        if (googleDriveResult === "connected") {
            if (reconnecting) toast.success("Google Drive reconnecté : les sources reprennent à la prochaine synchronisation.");
        } else {
            // The id keeps a single toast when the effect runs twice in development.
            toast.error(
                googleDriveResult === "no-drive-access"
                    ? "Connexion refusée : l'accès à vos fichiers Google Drive n'a pas été autorisé. Reconnectez-vous en cochant l'accès à vos fichiers sur l'écran de Google."
                    : "La connexion à Google Drive a échoué.",
                { id: "google-drive-connection", duration: 10_000 },
            );
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the result the page was opened with.
    }, [googleDriveResult]);

    const setKindOpen = (kind: AddKind) => (value: boolean) => setOpen(value ? kind : null);

    const dialogs = (
        <>
            <DriveFolderDialog open={open === "drive"} onOpenChange={setKindOpen("drive")} projects={projects} />
            <LocalDocumentImportDialog open={open === "local"} onOpenChange={setKindOpen("local")} queue={queue} />
            <BundleImportDialog open={open === "bundle"} onOpenChange={setKindOpen("bundle")} />
            {open !== "local" && queue.items.length > 0 && <ImportQueuePanel queue={queue} floating />}
        </>
    );

    return { open: setOpen, dialogs };
}

/** The menu of the "Ajouter une source" button. */
export function AddSourceMenu({ onPick, className }: { onPick: (kind: AddKind) => void; className?: string }) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button size="lg" className={className}>
                    <Plus data-icon="inline-start" />
                    Ajouter une source
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[min(20rem,calc(100vw-2rem))] p-1.5">
                {KINDS.map(({ kind, name, text, icon }) => (
                    <DropdownMenuItem key={kind} className="items-start gap-3 p-2.5" onSelect={() => onPick(kind)}>
                        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">{icon}</span>
                        <span className="flex flex-col gap-0.5">
                            <span className="text-sm font-semibold">{name}</span>
                            <span className="text-xs whitespace-normal text-muted-foreground">{text}</span>
                        </span>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
