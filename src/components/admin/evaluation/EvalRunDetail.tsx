"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { EvalCategory } from "@prisma/client";
import { ArrowLeft } from "lucide-react";

import type { EvalRunDetail as Run } from "@/lib/queries/admin-evaluation";
import { turnScore } from "@/lib/evaluation/measures";
import { CATEGORY_LABELS, CRITERION_LABELS, JUDGE_CRITERIA, SCOPE_LABELS, TOOL_LABELS, type ResultTurn } from "@/lib/evaluation/types";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EvalRunActions } from "./EvalRunActions";
import { RUN_STATUS } from "./EvalRuns";
import { formatDollars, formatMark, formatShare } from "./format";

const POLL_INTERVAL_MS = 5000;

type Cost = NonNullable<NonNullable<Run["summary"]>["cost"]>;
const tokens = (count: number) => `${(count / 1000).toFixed(0)} k`;
/** The tokens behind the cost: how much of the input the cache served. */
const usageHint = ({ answers: { usage } }: Cost) =>
  `Réponses : ${tokens(usage.input)} tokens d'entrée, ${tokens(usage.cacheWrite)} écrits dans le cache, ${tokens(usage.cacheRead)} lus depuis le cache, ${tokens(usage.output)} de sortie`;
const ORDERS = { worst: "Les moins bonnes d'abord", position: "Dans l'ordre du jeu" } as const;

type Result = Run["results"][number];

const questionScore = (result: Result) => {
  const scores = result.turns.flatMap((turn) => turnScore(turn) ?? []);
  return result.error || scores.length === 0 ? null : Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
};

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-lg font-medium tabular-nums" title={hint}>{value}</span>
    </div>
  );
}

export function EvalRunDetail({ run }: { run: Run }) {
  const router = useRouter();
  const [order, setOrder] = useState<keyof typeof ORDERS>("worst");
  const running = run.status === "QUEUED" || run.status === "RUNNING";

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => router.refresh(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [running, router]);

  const { summary } = run;
  const results = order === "worst"
    ? [...run.results].sort((a, b) => (questionScore(a) ?? -1) - (questionScore(b) ?? -1))
    : run.results;

  return (
    <div className="h-full overflow-y-auto">
      <div className="container flex w-full max-w-5xl flex-col gap-6 p-4">
        <div className="flex flex-col gap-2">
          <Link href={`/admin/evaluation/${run.setId}`} className="flex items-center gap-1 text-sm text-muted-foreground hover:underline">
            <ArrowLeft className="size-4" /> {run.set.name}
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl">{run.name}</h2>
            <Badge variant={RUN_STATUS[run.status].variant}>{RUN_STATUS[run.status].label}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">{SCOPE_LABELS[run.scope]}</p>
          {run.overrides !== "{}" && <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs break-words whitespace-pre-wrap">{run.overrides}</pre>}
          {running && run.total > 0 && (
            <div className="flex items-center gap-2">
              <Progress value={(run.progress / run.total) * 100} aria-label="Questions répondues" />
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {run.batchId ? "Réponses écrites ; Claude Opus les juge en lot (à moitié prix, en général moins d'une heure)" : `${run.progress} / ${run.total} réponses`}
              </span>
            </div>
          )}
          {run.errorMessage && <p className="text-sm text-destructive">{run.errorMessage}</p>}
        </div>

        <EvalRunActions run={run} />

        {summary && (
          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-6 rounded-md border p-4">
              <Figure label="Score global" value={summary.score === null ? "—" : `${summary.score} / 100`} hint="Moyenne des niveaux de chaque réponse" />
              <Figure label="Questions" value={`${summary.questions}`} />
              <Figure label="Réponses" value={`${summary.turns}`} />
              <Figure label="Échecs" value={`${summary.failed}`} />
              {summary.cost && <Figure label="Coût" value={formatDollars(summary.cost)} hint={usageHint(summary.cost)} />}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2 rounded-md border p-4">
                <h4 className="text-sm font-medium">Récupération</h4>
                <div className="flex flex-wrap gap-6">
                  <Figure label="Pages attendues trouvées" value={formatShare(summary.retrieval.recall)} hint="Dans les extraits de la recherche initiale" />
                  <Figure label="MRR" value={summary.retrieval.mrr === null ? "—" : summary.retrieval.mrr.toFixed(2).replace(".", ",")} hint="1 / rang de la première page attendue" />
                  <Figure label="Pages attendues citées" value={formatShare(summary.retrieval.cited)} />
                </div>
              </div>
              <div className="flex flex-col gap-2 rounded-md border p-4">
                <h4 className="text-sm font-medium">Outils</h4>
                <div className="flex flex-wrap gap-6">
                  <Figure label="Juge" value={formatMark(summary.tools.judge)} />
                  <Figure label="Outils attendus appelés" value={formatShare(summary.tools.expectedCalled)} />
                  <Figure label="Appels par réponse" value={summary.tools.callsPerTurn === null ? "—" : summary.tools.callsPerTurn.toFixed(1).replace(".", ",")} />
                  <Figure label="Appels répétés" value={`${summary.tools.repeated}`} />
                </div>
              </div>
              <div className="flex flex-col gap-2 rounded-md border p-4">
                <h4 className="text-sm font-medium">Mise en page</h4>
                <div className="flex flex-wrap gap-6">
                  <Figure label="Juge" value={formatMark(summary.layout.judge)} />
                  <Figure label="Bloc suggéré présent" value={formatShare(summary.layout.expectedBlock)} hint="Une indication de la question, pas une exigence : le juge tranche" />
                  <Figure label="Blocs valides" value={formatShare(summary.layout.valid)} />
                  <Figure label="Zooms sur le passage" value={formatShare(summary.layout.zoomQuote)} hint="Les mots cités par le zoom sont dans son extrait" />
                </div>
              </div>
              <div className="flex flex-col gap-2 rounded-md border p-4">
                <h4 className="text-sm font-medium">Réponse</h4>
                <div className="flex flex-wrap gap-6">
                  <Figure label="Fidélité" value={formatMark(summary.answer.faithfulness)} />
                  <Figure label="Exactitude" value={formatMark(summary.answer.correctness)} />
                  <Figure label="Complétude" value={formatMark(summary.answer.completeness)} />
                  <Figure label="Défauts de forme" value={`${summary.answer.styleIssues}`} hint="Emoji, réponse vide ou citation vers un extrait inexistant" />
                </div>
              </div>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Catégorie</TableHead>
                  <TableHead className="text-right">Questions</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(Object.entries(summary.byCategory) as [EvalCategory, { questions: number; score: number | null }][]).map(([category, entry]) => (
                  <TableRow key={category}>
                    <TableCell>{CATEGORY_LABELS[category]}</TableCell>
                    <TableCell className="text-right tabular-nums">{entry.questions}</TableCell>
                    <TableCell className="text-right tabular-nums">{entry.score ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        )}

        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium">Réponses ({run.results.length})</h3>
            <Select value={order} onValueChange={(value) => setOrder(value as keyof typeof ORDERS)}>
              <SelectTrigger className="w-56" aria-label="Ordre"><SelectValue>{ORDERS[order]}</SelectValue></SelectTrigger>
              <SelectContent>
                {(Object.keys(ORDERS) as (keyof typeof ORDERS)[]).map((value) => <SelectItem key={value} value={value}>{ORDERS[value]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <ol className="flex flex-col gap-2">
            {results.map((result) => <ResultCard key={result.id} result={result} documents={run.documents} />)}
          </ol>
        </section>
      </div>
    </div>
  );
}

function ResultCard({ result, documents }: { result: Result; documents: Record<string, string> }) {
  const score = questionScore(result);
  return (
    <li className="rounded-md border">
      <Collapsible>
        <CollapsibleTrigger className="flex w-full flex-wrap items-center gap-2 p-3 text-left hover:bg-accent">
          <span className="w-12 text-right font-medium tabular-nums">{score ?? "—"}</span>
          <span className="text-sm text-muted-foreground tabular-nums">n° {result.question.position + 1}</span>
          <Badge variant="secondary">{CATEGORY_LABELS[result.question.category]}</Badge>
          {result.question.holdout && <Badge variant="outline">Contrôle</Badge>}
          <span className="min-w-0 flex-1 truncate text-sm">{result.turns[0]?.turn.question ?? result.error}</span>
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-4 border-t p-3">
          {result.error && <p className="text-sm text-destructive">{result.error}</p>}
          {result.turns.map((turn, index) => <TurnView key={index} turn={turn} index={index} count={result.turns.length} documents={documents} />)}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function TurnView({ turn: result, index, count, documents }: { turn: ResultTurn; index: number; count: number; documents: Record<string, string> }) {
  const { turn, measures, judge } = result;
  const expected = new Set(turn.documentIds);
  return (
    <div className="flex flex-col gap-2">
      {count > 1 && <span className="text-xs font-medium text-muted-foreground">Tour {index + 1} · score {turnScore(result) ?? "—"}</span>}
      <p className="font-medium">{turn.question}</p>
      <p className="text-sm"><span className="text-muted-foreground">Réponse attendue : </span>{turn.reference}</p>
      <div className="max-h-80 overflow-y-auto rounded-md bg-muted p-3 text-sm whitespace-pre-wrap">{result.answer || "(réponse vide)"}</div>

      <div className="grid gap-2 text-xs sm:grid-cols-2">
        <div>
          <span className="font-medium">Recherche initiale</span>
          {measures.retrieval && (
            <span className="text-muted-foreground"> : {measures.retrieval.found} / {measures.retrieval.expected} page(s) attendue(s){measures.retrieval.rank ? `, la première au rang ${measures.retrieval.rank}` : ""}, {measures.retrieval.cited} citée(s)</span>
          )}
          <ul className="mt-1 list-none">
            {result.excerpts.map((excerpt) => (
              <li key={excerpt.number} className={expected.has(excerpt.documentId) ? "font-medium" : "text-muted-foreground"}>
                [{excerpt.number}] {excerpt.documentName}{excerpt.number > result.firstPass ? " (outil)" : ""}{expected.has(excerpt.documentId) ? " — attendue" : ""}
              </li>
            ))}
          </ul>
          {turn.documentIds.filter((id) => !result.excerpts.some((excerpt) => excerpt.documentId === id)).map((id) => (
            <p key={id} className="text-destructive">Jamais trouvée : {documents[id] ?? id}</p>
          ))}
        </div>
        <div className="flex flex-col gap-1">
          <span>
            <span className="font-medium">Outils</span>
            <span className="text-muted-foreground"> (attendus : {turn.tools.length ? turn.tools.map((tool) => TOOL_LABELS[tool]).join(", ") : "aucun"})</span>
          </span>
          {result.tools.length === 0 ? <span className="text-muted-foreground">aucun appel</span> : (
            <ul className="list-none">
              {result.tools.map((call, i) => <li key={i} className="truncate" title={JSON.stringify(call.input)}>{call.name} {JSON.stringify(call.input)}</li>)}
            </ul>
          )}
          <span>
            <span className="font-medium">Blocs</span>
            <span className="text-muted-foreground"> : {measures.layout.blocks.join(", ") || "aucun"} (suggéré : {turn.block ?? "aucun"}){measures.layout.invalid ? `, ${measures.layout.invalid} invalide(s)` : ""}{measures.layout.zoomQuoteFound === false ? ", zoom hors de son extrait" : ""}</span>
          </span>
          <span className="text-muted-foreground">{(result.durationMs / 1000).toFixed(0)} s</span>
        </div>
      </div>

      {judge && (
        <Table>
          <TableBody>
            {JUDGE_CRITERIA.map((criterion) => (
              <TableRow key={criterion}>
                <TableCell className="w-40 align-top text-xs">{CRITERION_LABELS[criterion]}</TableCell>
                <TableCell className="w-10 align-top text-xs font-medium tabular-nums">{judge[criterion].score}/5</TableCell>
                <TableCell className="text-xs whitespace-normal text-muted-foreground">{judge[criterion].reason}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
