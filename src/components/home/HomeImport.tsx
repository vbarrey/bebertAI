"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";

import { GoogleDriveImportDialog } from "@/components/documents/GoogleDriveImportDialog";
import { ImportQueuePanel } from "@/components/documents/ImportQueuePanel";
import { LocalDocumentImportDialog } from "@/components/documents/LocalDocumentImportDialog";
import { useImportQueue } from "@/components/documents/useImportQueue";
import { Button } from "@/components/ui/button";

// How often the home page asks the server again while documents are being read.
const REFRESH_MS = 5000;

/** Renders the page again from the server while documents are being read: the counts and the progress follow. */
export function ReadingRefresh({ reading }: { reading: boolean }) {
  const router = useRouter();

  useEffect(() => {
    if (!reading) return;
    // Not while the tab is hidden; at once when it shows again.
    const refresh = () => {
      if (!document.hidden) router.refresh();
    };
    const interval = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [reading, router]);

  return null;
}

/**
 * The two ways to give documents to Bebert, with the import dialogs of the documents page. Kept on the page once the
 * cards are gone (the first documents ready): the files still queued go on being imported.
 */
export function HomeImport({ driveConnected, cards }: { driveConnected: boolean; cards: boolean }) {
  const router = useRouter();
  const [localOpen, setLocalOpen] = useState(false);
  const [driveOpen, setDriveOpen] = useState(false);
  // Kept here, not in the dialogs: the import goes on once they are closed.
  const queue = useImportQueue({ addDocuments: () => router.refresh(), onIndexingStarted: () => router.refresh() });

  return (
    <>
    {cards && <div className="grid gap-4 sm:grid-cols-2">
      <section className="flex flex-col gap-3.5 rounded-2xl border bg-card p-6">
        <div className="flex size-11 items-center justify-center rounded-xl bg-muted">
          <Image src="/icons/google-drive.svg" alt="" width={22} height={22} />
        </div>
        <div className="space-y-1">
          <h2 className="font-heading text-lg font-semibold">Connecter Google Drive</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Choisissez des fichiers ou des dossiers de votre Drive : Bebert les lit pour répondre à vos questions.
          </p>
        </div>
        <Button variant="signal" size="lg" className="mt-auto h-11 self-start px-4 text-sm" onClick={() => setDriveOpen(true)}>
          {driveConnected ? "Choisir dans Drive" : "Connecter Drive"}
        </Button>
      </section>

      <section className="flex flex-col gap-3.5 rounded-2xl border border-dashed border-muted-foreground/50 bg-muted/40 p-6">
        <div className="flex size-11 items-center justify-center rounded-xl bg-muted">
          <Upload className="size-5" aria-hidden />
        </div>
        <div className="space-y-1">
          <h2 className="font-heading text-lg font-semibold">Déposer des fichiers</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Des PDF, documents Word, textes ou images, ou un dossier entier.
          </p>
        </div>
        <Button variant="outline" size="lg" className="mt-auto h-11 self-start bg-background px-4 text-sm" onClick={() => setLocalOpen(true)}>
          Choisir des fichiers
        </Button>
      </section>
    </div>}

      <LocalDocumentImportDialog open={localOpen} onOpenChange={setLocalOpen} queue={queue} />
      <GoogleDriveImportDialog open={driveOpen} onOpenChange={setDriveOpen} queue={queue} />
      {!localOpen && !driveOpen && queue.items.length > 0 && <ImportQueuePanel queue={queue} floating />}
    </>
  );
}
