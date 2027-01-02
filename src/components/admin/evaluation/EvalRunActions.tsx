"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";

import { applyEvalRunToPipeline, createEvalRun, proposeEvalImprovements } from "@/lib/mutations/admin-evaluation";
import type { EvalRunDetail } from "@/lib/queries/admin-evaluation";
import type { Proposal } from "@/lib/evaluation/propose";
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
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

export function EvalRunActions({ run }: { run: EvalRunDetail }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const done = run.status === "COMPLETED";
  const variant = run.overrides !== "{}";
  const others = run.set.runs.filter((other) => other.id !== run.id);
  const setPage = `/admin/evaluation/${run.setId}`;

  function launch(name: string, scope: "TRAIN" | "HOLDOUT", overrides: string) {
    startTransition(async () => {
      const { error } = await createEvalRun(run.setId, { name, scope, overrides });
      if (error) toast.error(error);
      else {
        toast.success("Évaluation lancée.");
        router.push(setPage);
      }
    });
  }

  function propose() {
    startTransition(async () => {
      const { error } = await proposeEvalImprovements(run.id);
      if (error) toast.error(error);
    });
  }

  function apply() {
    startTransition(async () => {
      const { error } = await applyEvalRunToPipeline(run.id);
      if (error) toast.error(error);
      else toast.success("Variante appliquée au pipeline : le chat l'utilise dès la prochaine question.");
    });
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {others.length > 0 && done && (
          <Select onValueChange={(other) => router.push(`${setPage}/compare?a=${other}&b=${run.id}`)}>
            <SelectTrigger className="w-64" aria-label="Comparer avec"><SelectValue placeholder="Comparer avec…" /></SelectTrigger>
            <SelectContent>
              {others.map((other) => <SelectItem key={other.id} value={other.id}>{other.name}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        {done && (
          <Button variant="outline" disabled={pending} onClick={propose}>
            {pending ? <Spinner /> : <Sparkles />}
            {run.proposals ? "Proposer à nouveau" : "Proposer des améliorations"}
          </Button>
        )}
        {done && variant && run.scope !== "HOLDOUT" && run.scope !== "ALL" && (
          <Button variant="outline" disabled={pending} onClick={() => launch(`${run.name} (contrôle)`, "HOLDOUT", run.overrides)}>
            Confirmer sur les questions de contrôle
          </Button>
        )}
        {done && variant && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="outline" disabled={pending}>Appliquer au pipeline</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Appliquer « {run.name} » au pipeline ?</AlertDialogTitle>
                <AlertDialogDescription>
                  Ces modifications sont écrites sur le pipeline actuel et enregistrées : tous les utilisateurs les ont dès leur
                  prochaine question. Comparez d&apos;abord la variante à la référence, questions de contrôle comprises.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs">{run.overrides}</pre>
              <AlertDialogFooter>
                <AlertDialogCancel>Annuler</AlertDialogCancel>
                <AlertDialogAction onClick={apply}>Appliquer</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>

      {pending && !run.proposals && <p className="text-sm text-muted-foreground">Claude Opus lit les moins bonnes réponses : une à deux minutes.</p>}

      {run.proposals && (
        <div className="flex flex-col gap-3 rounded-md border p-4">
          <h3 className="font-medium">Propositions de Claude Opus</h3>
          <p className="text-sm whitespace-pre-wrap">{run.proposals.diagnosis}</p>
          <div className="grid gap-3 md:grid-cols-2">
            {run.proposals.proposals.map((proposal) => (
              <ProposalCard key={proposal.name} proposal={proposal} disabled={pending} onTest={() => launch(proposal.name, "TRAIN", proposal.overrides)} />
            ))}
          </div>
          {run.proposals.codeIdeas.length > 0 && (
            <div className="text-sm">
              <span className="font-medium">Idées de changement dans le code</span>
              <ul className="list-disc pl-5 text-muted-foreground">
                {run.proposals.codeIdeas.map((idea) => <li key={idea}>{idea}</li>)}
              </ul>
            </div>
          )}
          {run.proposals.rejected.length > 0 && (
            <p className="text-xs text-muted-foreground">Écartées (modifications invalides) : {run.proposals.rejected.join(", ")}.</p>
          )}
        </div>
      )}
    </section>
  );
}

function ProposalCard({ proposal, disabled, onTest }: { proposal: Proposal; disabled: boolean; onTest: () => void }) {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <span className="font-medium">{proposal.name}</span>
      <p className="text-sm">{proposal.rationale}</p>
      <p className="text-xs text-muted-foreground">Effet attendu : {proposal.expectedEffect}</p>
      <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">{proposal.overrides}</pre>
      <Button size="sm" className="self-start" disabled={disabled} onClick={onTest}>Tester sur les questions de travail</Button>
    </div>
  );
}
