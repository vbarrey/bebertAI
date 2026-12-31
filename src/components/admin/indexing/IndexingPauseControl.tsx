"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pause, Play } from "lucide-react";
import { toast } from "sonner";

import { pauseIndexing, releaseGpu, resumeIndexing } from "@/lib/mutations/admin-indexing";
import { pauseLabel, type IndexingPause } from "@/lib/queue/pause";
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
import { Spinner } from "@/components/ui/spinner";
import { TruncatedText } from "@/components/ui/truncated-text";

// How long the full pause waits for the documents being indexed before giving up on freeing the GPU.
const RELEASE_TIMEOUT_MS = 10 * 60_000;
const RELEASE_POLL_MS = 3000;

export function PauseBadge({ pause }: { pause: IndexingPause | null }) {
  if (!pause) return <Badge variant="destructive">File injoignable</Badge>;
  return <Badge variant={pause.paused ? "outline" : "secondary"}>{pauseLabel(pause)}</Badge>;
}

export function IndexingPauseControl({ pause }: { pause: IndexingPause | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // The documents still being indexed while the full pause waits for them.
  const [waitingFor, setWaitingFor] = useState<number | null>(null);

  if (!pause) {
    return <p className="text-sm text-destructive">État de la file inconnu : Redis est injoignable.</p>;
  }

  function act(action: () => Promise<{ error?: string }>, success: string) {
    startTransition(async () => {
      const { error } = await action();
      if (error) toast.error(error);
      else toast.success(success);
      router.refresh();
    });
  }

  function release() {
    startTransition(async () => {
      for (const deadline = Date.now() + RELEASE_TIMEOUT_MS; ;) {
        const result = await releaseGpu();
        if (result.error) {
          toast.error(result.error);
          break;
        }
        if (result.failures) {
          if (result.failures.length === 0) toast.success("Indexation en pause, GPU libéré.");
          else toast.warning(`Indexation en pause. ${result.failures.join(" ")}`);
          break;
        }
        setWaitingFor(result.active ?? 0);
        if (Date.now() > deadline) {
          toast.error("Des documents sont encore en cours d'indexation : l'indexation est en pause, mais le GPU n'a pas été libéré. Réessayez « Libérer le GPU ».");
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, RELEASE_POLL_MS));
      }
      setWaitingFor(null);
      router.refresh();
    });
  }

  const releaseDialog = (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" disabled={pending}>
          {pause.paused ? "Libérer le GPU" : "Pause et libérer le GPU"}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Mettre l&apos;indexation en pause et libérer le GPU ?</AlertDialogTitle>
          <AlertDialogDescription>
            Les documents en cours d&apos;indexation se terminent, puis les modèles locaux sont déchargés du GPU (Ollama
            se recharge seul au premier appel, vLLM s&apos;endort). Jusqu&apos;à la reprise, les modèles vLLM ne répondent
            plus, dans le chat non plus. « Reprendre » les réveille avant de relancer l&apos;indexation.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Annuler</AlertDialogCancel>
          <AlertDialogAction onClick={release}>Pause et libérer le GPU</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return (
    <div className="space-y-2">
      <p className="text-sm">
        <span className="font-medium">{pauseLabel(pause)}</span>
        <span className="text-muted-foreground"> · {pause.pending} document(s) en attente, {pause.active} en cours</span>
      </p>

      {pause.paused && (
        <p className="text-sm text-muted-foreground">
          Les indexations lancées pendant la pause (imports, réindexations) sont mises en file et attendent la reprise.
        </p>
      )}

      {pause.gpuReleased?.failures.map((failure) => (
        <TruncatedText key={failure} className="text-sm text-destructive">{failure}</TruncatedText>
      ))}

      {waitingFor !== null && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Spinner />
          Attente de la fin de {waitingFor} document(s) en cours avant de libérer le GPU…
        </p>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        {pause.paused ? (
          <Button disabled={pending} onClick={() => act(resumeIndexing, "Indexation reprise.")}>
            <Play />
            Reprendre
          </Button>
        ) : (
          <Button variant="outline" disabled={pending} onClick={() => act(pauseIndexing, "Indexation en pause.")}>
            <Pause />
            Mettre en pause
          </Button>
        )}
        {!pause.gpuReleased && releaseDialog}
      </div>
    </div>
  );
}
