"use client";

import { useState } from "react";
import {
    HardDrive,
    PackageOpen,
    Plus,
} from "lucide-react";
import Image from "next/image";

import { Button } from "@/components/ui/button";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";

import { LocalDocumentImportDialog } from "./LocalDocumentImportDialog";
import { GoogleDriveImportDialog } from "./GoogleDriveImportDialog";
import { BundleImportDialog } from "./BundleImportDialog";
import { ImportQueuePanel } from "./ImportQueuePanel";
import { useImportQueue } from "./useImportQueue";
import { Document } from "@prisma/client";

type Props = {
    addDocuments: (documents: Document[]) => void;
    onIndexingStarted: (jobId: string) => void;
    // Imported for this project only.
    projectId?: string;
}

export function DocumentImportPopover({ addDocuments, onIndexingStarted, projectId }: Props) {
    const [popoverOpen, setPopoverOpen] =
        useState(false);

    const [localImportOpen, setLocalImportOpen] =
        useState(false);

    const [bundleImportOpen, setBundleImportOpen] =
        useState(false);

    const [driveImportOpen, setDriveImportOpen] =
        useState(false);

    // Kept here, not in the dialogs: the import goes on once they are closed.
    const queue = useImportQueue({ addDocuments, onIndexingStarted, projectId });

    return (
        <>
            <Popover
                open={popoverOpen}
                onOpenChange={setPopoverOpen}
            >
                <PopoverTrigger asChild>
                    <Button>
                        <Plus data-icon="inline-start" />
                        {projectId ? "Importer dans le projet" : "Ajouter / Importer"}
                    </Button>
                </PopoverTrigger>

                <PopoverContent
                    align="end"
                    className="w-64 p-2"
                >
                    <Button
                        variant="ghost"
                        className="w-full justify-start"
                        onClick={() => {
                            setPopoverOpen(false);
                            setLocalImportOpen(true);
                        }}
                    >
                        <HardDrive className="mr-2 size-4" />
                        Depuis cet appareil
                    </Button>

                    <Button
                        variant="ghost"
                        className="w-full justify-start"
                        onClick={() => {
                            setPopoverOpen(false);
                            setDriveImportOpen(true);
                        }}
                    >
                        <Image
                            src="/icons/google-drive.svg"
                            alt=""
                            className="size-4 mr-2"
                            width={20}
                            height={20}
                        />
                        Google Drive
                    </Button>

                    {/* Into the library, whatever the page: not offered from a project. */}
                    {!projectId && (
                        <Button
                            variant="ghost"
                            className="w-full justify-start"
                            onClick={() => {
                                setPopoverOpen(false);
                                setBundleImportOpen(true);
                            }}
                        >
                            <PackageOpen className="mr-2 size-4" />
                            Export BebertAI (.bebert)
                        </Button>
                    )}
                </PopoverContent>
            </Popover>

            <LocalDocumentImportDialog
                open={localImportOpen}
                onOpenChange={setLocalImportOpen}
                queue={queue}
            />

            <BundleImportDialog open={bundleImportOpen} onOpenChange={setBundleImportOpen} />

            <GoogleDriveImportDialog
                open={driveImportOpen}
                onOpenChange={setDriveImportOpen}
                queue={queue}
            />

            {!localImportOpen && !driveImportOpen && queue.items.length > 0 && (
                <ImportQueuePanel queue={queue} floating />
            )}
        </>
    );
}