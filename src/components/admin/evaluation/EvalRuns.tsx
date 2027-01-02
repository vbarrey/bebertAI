"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { EvalRunScope, JobStatus } from "@prisma/client";
import { Square, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { cancelEvalRun, createEvalRun, deleteEvalRun } from "@/lib/mutations/admin-evaluation";
import type { EvalSetDetail } from "@/lib/queries/admin-evaluation";
import { estimateRunCost, SCOPE_LABELS } from "@/lib/evaluation/types";
import { seededRandom, shuffle } from "@/lib/evaluation/corpus";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { formatDollars, formatMark, formatShare } from "./format";

const POLL_INTERVAL_MS = 5000;
const QUICK_SIZE = 40;

export const RUN_STATUS: Record<JobStatus, { label: string; variant: "outline" | "secondary" | "destructive" }> = {
  QUEUED: { label: "En file", variant: "outline" },
  RUNNING: { label: "En cours", variant: "secondary" },
  COMPLETED: { label: "Terminée", variant: "outline" },
  FAILED: { label: "Erreur", variant: "destructive" },
  CANCELLED: { label: "Arrêtée", variant: "destructive" },
};

/** The validated questions a scope takes, as run.ts selects them. */
function scopeQuestions(questions: EvalSetDetail["questions"], scope: EvalRunScope) {
  const validated = questions.filter((question) => question.status === "VALIDATED");
  if (scope === "ALL") return validated;
  if (scope === "HOLDOUT") return validated.filter((question) => question.holdout);
  const train = validated.filter((question) => !question.holdout);
  return scope === "TRAIN" ? train : shuffle(train, seededRandom(1)).slice(0, QUICK_SIZE);
}

export function EvalRuns({ set }: { set: EvalSetDetail }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState("Pipeline actuel");
  const [scope, setScope] = useState<EvalRunScope>("QUICK");
  const [overrides, setOverrides] = useState("");

  const active = set.runs.some((run) => run.status === "QUEUED" || run.status === "RUNNING");
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, router]);

  const selected = scopeQuestions(set.questions, scope);
  const turns = selected.reduce((total, question) => total + question.turns.length, 0);

  function act(action: () => Promise<{ error?: string }>, success?: string) {
    startTransition(async () => {
      const { error } = await action();
      if (error) toast.error(error);
      else if (success) toast.success(success);
    });
  }

  return (
    <section className="flex flex-col gap-3">
      <h3 className="font-medium">Évaluations</h3>

      <div className="flex flex-col gap-2 rounded-md border p-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="Nom" aria-label="Nom de l'évaluation" className="sm:max-w-64" />
          <Select value={scope} onValueChange={(value) => setScope(value as EvalRunScope)}>
            <SelectTrigger className="sm:w-80" aria-label="Questions">
              <SelectValue>{SCOPE_LABELS[scope]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(SCOPE_LABELS) as EvalRunScope[]).map((value) => (
                <SelectItem key={value} value={value}>{SCOPE_LABELS[value]} ({scopeQuestions(set.questions, value).length})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Textarea
          value={overrides}
          onChange={(event) => setOverrides(event.target.value)}
          rows={3}
          className="font-mono text-xs"
          aria-label="Modifications du pipeline"
          placeholder={'Variante (facultatif) : modifications du pipeline en JSON, par exemple {"retrieval": {"topK": 8}, "agent": {"maxToolRounds": 2}}'}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={pending || selected.length === 0 || !name.trim()}
            onClick={() => act(() => createEvalRun(set.id, { name, scope, overrides }), "Évaluation lancée.")}
          >
            Lancer l&apos;évaluation
          </Button>
          <span className="text-sm text-muted-foreground">
            {selected.length === 0
              ? "Aucune question validée dans cette sélection."
              : `${selected.length} questions, ${turns} réponses : environ ${estimateRunCost(selected.length, turns)} $ (réponses et jugement par Claude Opus 5.5).`}
          </span>
        </div>
      </div>

      {set.runs.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nom</TableHead>
              <TableHead>État</TableHead>
              <TableHead className="text-right">Score</TableHead>
              <TableHead className="text-right">Récupération</TableHead>
              <TableHead className="text-right">Outils</TableHead>
              <TableHead className="text-right">Mise en page</TableHead>
              <TableHead className="text-right">Exactitude</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {set.runs.map((run) => {
              const running = run.status === "QUEUED" || run.status === "RUNNING";
              return (
                <TableRow key={run.id}>
                  <TableCell>
                    <Link href={`/admin/evaluation/${set.id}/runs/${run.id}`} className="font-medium hover:underline">{run.name}</Link>
                    <div className="text-xs text-muted-foreground">
                      {SCOPE_LABELS[run.scope]}
                      {run.overrides !== "{}" && <> · <code className="line-clamp-2 break-all">{run.overrides}</code></>}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <Badge variant={RUN_STATUS[run.status].variant}>{RUN_STATUS[run.status].label}</Badge>
                      {running && run.total > 0 && <Progress value={(run.progress / run.total) * 100} aria-label="Questions évaluées" />}
                      {running && run.total > 0 && (
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {run.batchId ? "Réponses écrites, jugement en lot chez Anthropic" : `${run.progress} / ${run.total}`}
                        </span>
                      )}
                      {run.summary?.cost && <span className="text-xs text-muted-foreground">{formatDollars(run.summary.cost)}</span>}
                      {run.errorMessage && <span className="text-xs text-muted-foreground">{run.errorMessage}</span>}
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{run.summary?.score ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatShare(run.summary?.retrieval.recall)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMark(run.summary?.tools.judge)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMark(run.summary?.layout.judge)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMark(run.summary?.answer.correctness)}</TableCell>
                  <TableCell className="text-right">
                    {running ? (
                      <Button variant="ghost" size="icon" disabled={pending} aria-label={`Arrêter ${run.name}`} onClick={() => act(() => cancelEvalRun(run.id))}>
                        <Square />
                      </Button>
                    ) : (
                      <Button variant="ghost" size="icon" disabled={pending} aria-label={`Supprimer ${run.name}`} onClick={() => act(() => deleteEvalRun(run.id))}>
                        <Trash2 />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
