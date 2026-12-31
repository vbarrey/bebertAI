"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { IndexingStatus, JobStatus } from "@prisma/client";
import { RefreshCw, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { reindexStaleDocuments, rereadImages, retryDocumentsIndexing, retryFailedDocuments } from "@/lib/mutations/admin-indexing";
import type { IndexingOverview } from "@/lib/queries/admin-indexing";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TruncatedText } from "@/components/ui/truncated-text";
import type { IndexingPause } from "@/lib/queue/pause";
import { IndexingPauseControl, PauseBadge } from "./IndexingPauseControl";

const JOB_STATUS: Record<JobStatus, { label: string; variant: "outline" | "secondary" | "destructive" }> = {
  QUEUED: { label: "En file", variant: "outline" },
  RUNNING: { label: "En cours", variant: "secondary" },
  COMPLETED: { label: "Terminé", variant: "outline" },
  FAILED: { label: "Erreur", variant: "destructive" },
  CANCELLED: { label: "Annulé", variant: "destructive" },
};

// The labels of DocumentStatusBadge, without its progress card: a count has no progress.
const DOCUMENT_STATUS: Record<IndexingStatus, string> = {
  UNPLANNED: "Jamais indexé",
  PENDING: "En attente",
  PROCESSING: "En cours",
  PROCESSED: "Indexé",
  FAILED: "Erreur",
  CANCELLED: "Annulé",
  NEEDREINDEX: "À réindexer",
};

const POLL_INTERVAL_MS = 5000;

/** Server and browser time zones can differ: the browser's rendering wins. */
function DateTime({ value }: { value: Date | null }) {
  if (!value) return <span className="text-muted-foreground">—</span>;

  return (
    <time dateTime={value.toISOString()} suppressHydrationWarning>
      {value.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}
    </time>
  );
}

export function IndexingAdmin({ overview: { counts, stale, empty, unreadImages, jobs }, pause, readingEstimate }: {
  overview: IndexingOverview;
  // null: Redis out of reach.
  pause: IndexingPause | null;
  // How long and how much reading the unread images takes.
  readingEstimate: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const active = jobs.some((job) => job.status === "QUEUED" || job.status === "RUNNING");
  const failed = counts.FAILED + counts.CANCELLED;

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, router]);

  function run(action: () => Promise<{ queued: number; error?: string }>) {
    startTransition(async () => {
      const { queued, error } = await action();

      if (queued > 0) {
        toast.success(pause?.paused
          ? `${queued} document(s) mis en file : l'indexation est en pause, ils seront traités à la reprise.`
          : `${queued} document(s) mis en file d'indexation.`);
      }
      if (error) toast.error(error);
    });
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="container flex w-full max-w-6xl flex-col gap-8 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-xl">Indexation</h2>
            <PauseBadge pause={pause} />
          </div>
          <Button variant="outline" size="sm" onClick={() => router.refresh()}>
            <RefreshCw />
            Actualiser
          </Button>
        </div>

        <p className="text-sm text-muted-foreground">
          Cette page montre l&apos;indexation des documents de tous les utilisateurs : leurs noms et les erreurs, jamais leur contenu.
        </p>

        <section className="space-y-3">
          <h3 className="font-medium">File d&apos;indexation</h3>
          <IndexingPauseControl pause={pause} />
        </section>

        <section className="space-y-3">
          <h3 className="font-medium">Documents</h3>
          <ul className="flex flex-wrap gap-3">
            {(Object.keys(DOCUMENT_STATUS) as IndexingStatus[]).map((status) => (
              <li key={status} className="flex items-center gap-2 rounded-md border px-3 py-2">
                <span className="text-sm text-muted-foreground">{DOCUMENT_STATUS[status]}</span>
                <span className="text-sm font-medium tabular-nums">{counts[status]}</span>
              </li>
            ))}
            <li className="flex items-center gap-2 rounded-md border px-3 py-2">
              <span className="text-sm text-muted-foreground">Pages sans contenu exploitable</span>
              <span className="text-sm font-medium tabular-nums">{empty}</span>
            </li>
          </ul>

          <div className="flex flex-col gap-2 sm:flex-row">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button disabled={pending || stale === 0}>Réindexer les documents à réindexer ({stale})</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Réindexer {stale} document(s) ?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {stale} document(s) de tous les utilisateurs seront réindexés : coût d&apos;embedding chez le fournisseur.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Annuler</AlertDialogCancel>
                  <AlertDialogAction onClick={() => run(reindexStaleDocuments)}>Réindexer</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>

            <Button variant="outline" disabled={pending || failed === 0} onClick={() => run(retryFailedDocuments)}>
              Relancer les échecs ({failed})
            </Button>

            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" disabled={pending || unreadImages === 0}>
                  Relire toutes les images avec la méthode actuelle ({unreadImages})
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Relire {unreadImages} image(s) ?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {unreadImages} image(s) lue(s) par une autre méthode ou jamais lue(s) seront relues avec la lecture
                    du pipeline (Administration &gt; Pipeline) : {readingEstimate}. Elles restent cherchables d&apos;ici là.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Annuler</AlertDialogCancel>
                  <AlertDialogAction onClick={() => run(rereadImages)}>Relire</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="font-medium">Dernières tâches d&apos;indexation</h3>

          {jobs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune tâche d&apos;indexation.</p>
          ) : (
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-48">Utilisateur</TableHead>
                  <TableHead className="w-56">Document</TableHead>
                  <TableHead className="w-24">Statut</TableHead>
                  <TableHead className="w-32">Début</TableHead>
                  <TableHead className="w-32">Fin</TableHead>
                  <TableHead className="w-64">Erreur</TableHead>
                  <TableHead className="w-12"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {jobs.map((job) => (
                  <TableRow key={job.id}>
                    <TableCell>
                      <TruncatedText className="font-medium">{job.user.name}</TruncatedText>
                      <TruncatedText className="text-xs text-muted-foreground">{job.user.email}</TruncatedText>
                    </TableCell>
                    <TableCell>
                      <TruncatedText>{job.document.displayName}</TruncatedText>
                    </TableCell>
                    <TableCell>
                      <Badge variant={JOB_STATUS[job.status].variant}>{JOB_STATUS[job.status].label}</Badge>
                    </TableCell>
                    <TableCell><DateTime value={job.startedAt} /></TableCell>
                    <TableCell><DateTime value={job.finishedAt} /></TableCell>
                    <TableCell>
                      {job.errorMessage ? (
                        <TruncatedText className="text-destructive">{job.errorMessage}</TruncatedText>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {(job.document.indexingStatus === "FAILED" || job.document.indexingStatus === "CANCELLED") && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          disabled={pending}
                          onClick={() => run(() => retryDocumentsIndexing([job.document.id]))}
                          aria-label={`Relancer l'indexation de « ${job.document.displayName} »`}
                        >
                          <RotateCcw />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      </div>
    </div>
  );
}
