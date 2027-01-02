"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { EvalCategory } from "@prisma/client";
import { ArrowLeft } from "lucide-react";

import type { EvalRunDetail } from "@/lib/queries/admin-evaluation";
import { SAME_SCORE, type ComparedQuestion, type SplitComparison } from "@/lib/evaluation/compare";
import type { RunSummary } from "@/lib/evaluation/measures";
import { CATEGORY_LABELS, CRITERION_LABELS, JUDGE_CRITERIA, type ResultTurn } from "@/lib/evaluation/types";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatMark, formatShare } from "./format";

type Figure = { label: string; value: (summary: RunSummary) => number | null; format: (value: number | null) => string; scale: number };

const FIGURES: Figure[] = [
  { label: "Score global", value: (s) => s.score, format: (v) => (v === null ? "—" : `${v}`), scale: 1 },
  { label: "Pages attendues trouvées", value: (s) => s.retrieval.recall, format: formatShare, scale: 100 },
  { label: "Pages attendues citées", value: (s) => s.retrieval.cited, format: formatShare, scale: 100 },
  { label: "Outils (juge)", value: (s) => s.tools.judge, format: formatMark, scale: 1 },
  { label: "Appels d'outils par réponse", value: (s) => s.tools.callsPerTurn, format: (v) => (v === null ? "—" : v.toFixed(2).replace(".", ",")), scale: 1 },
  { label: "Mise en page (juge)", value: (s) => s.layout.judge, format: formatMark, scale: 1 },
  { label: "Fidélité aux extraits", value: (s) => s.answer.faithfulness, format: formatMark, scale: 1 },
  { label: "Exactitude", value: (s) => s.answer.correctness, format: formatMark, scale: 1 },
  { label: "Complétude", value: (s) => s.answer.completeness, format: formatMark, scale: 1 },
  { label: "Défauts de forme", value: (s) => s.answer.styleIssues, format: (v) => (v === null ? "—" : `${v}`), scale: 1 },
];

const signed = (value: number, digits = 0) => {
  const rounded = Number(value.toFixed(digits));
  return rounded === 0 ? "0" : `${rounded > 0 ? "+" : ""}${rounded.toFixed(digits).replace(".", ",")}`;
};

function Delta({ a, b, figure }: { a: number | null; b: number | null; figure: Figure }) {
  if (a === null || b === null) return <span className="text-muted-foreground">—</span>;
  const delta = (b - a) * figure.scale;
  const digits = figure.scale === 1 && !Number.isInteger(delta) ? 2 : 0;
  // Fewer form issues or tool calls is not "worse": only the sign is shown for those, uncoloured.
  const neutral = figure.label === "Défauts de forme" || figure.label === "Appels d'outils par réponse";
  return <span className={cn("tabular-nums", !neutral && delta > 0 && "text-green-700 dark:text-green-400", !neutral && delta < 0 && "text-destructive")}>{signed(delta, digits)}</span>;
}

function Split({ label, split }: { label: string; split: SplitComparison }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border p-3">
      <span className="text-sm font-medium">{label} ({split.questions})</span>
      <span className="text-sm">
        <span className="text-green-700 dark:text-green-400">{split.better} meilleures</span>, <span className="text-destructive">{split.worse} moins bonnes</span>, {split.same} stables
      </span>
      <span className="text-xs text-muted-foreground">Écart moyen : {split.meanDelta === null ? "—" : signed(split.meanDelta, 1)} point(s) par question</span>
    </div>
  );
}

export function EvalCompare({ a, b, questions, work, control, changed }: {
  a: EvalRunDetail;
  b: EvalRunDetail;
  questions: ComparedQuestion[];
  work: SplitComparison;
  control: SplitComparison;
  changed: number;
}) {
  const router = useRouter();
  const setPage = `/admin/evaluation/${a.setId}`;
  const turnsOf = (run: EvalRunDetail) => new Map(run.results.map((result) => [result.question.id, result.turns]));
  const turnsA = turnsOf(a);
  const turnsB = turnsOf(b);
  const categories = [...new Set([...Object.keys(a.summary?.byCategory ?? {}), ...Object.keys(b.summary?.byCategory ?? {})])] as EvalCategory[];

  const pick = (side: "a" | "b", id: string) => router.push(`${setPage}/compare?a=${side === "a" ? id : a.id}&b=${side === "b" ? id : b.id}`);

  return (
    <div className="h-full overflow-y-auto">
      <div className="container flex w-full max-w-6xl flex-col gap-6 p-4">
        <div className="flex flex-col gap-2">
          <Link href={setPage} className="flex items-center gap-1 text-sm text-muted-foreground hover:underline">
            <ArrowLeft className="size-4" /> {a.set.name}
          </Link>
          <h2 className="text-xl">Comparaison</h2>
          <div className="flex flex-wrap items-center gap-2">
            {(["a", "b"] as const).map((side) => (
              <Select key={side} value={side === "a" ? a.id : b.id} onValueChange={(id) => pick(side, id)}>
                <SelectTrigger className="w-72" aria-label={side === "a" ? "Référence" : "Comparée"}>
                  <SelectValue>{side === "a" ? `A : ${a.name}` : `B : ${b.name}`}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {a.set.runs.map((run) => <SelectItem key={run.id} value={run.id}>{run.name}</SelectItem>)}
                </SelectContent>
              </Select>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            Les écarts par question portent sur les questions posées à l&apos;identique des deux côtés ; un écart de moins de {SAME_SCORE} points
            compte comme stable (le juge varie d&apos;un lancement à l&apos;autre).{changed > 0 && ` ${changed} question(s) corrigée(s) entre les deux sont laissées de côté.`}
            {" "}Les chiffres globaux ci-dessous portent chacun sur toute leur évaluation.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Split label="Questions de travail" split={work} />
          <Split label="Questions de contrôle" split={control} />
        </div>

        {a.summary && b.summary && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead />
                <TableHead className="text-right">A</TableHead>
                <TableHead className="text-right">B</TableHead>
                <TableHead className="text-right">B − A</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {FIGURES.map((figure) => (
                <TableRow key={figure.label}>
                  <TableCell>{figure.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{figure.format(figure.value(a.summary!))}</TableCell>
                  <TableCell className="text-right tabular-nums">{figure.format(figure.value(b.summary!))}</TableCell>
                  <TableCell className="text-right"><Delta a={figure.value(a.summary!)} b={figure.value(b.summary!)} figure={figure} /></TableCell>
                </TableRow>
              ))}
              {categories.map((category) => {
                const scoreA = a.summary!.byCategory[category]?.score ?? null;
                const scoreB = b.summary!.byCategory[category]?.score ?? null;
                return (
                  <TableRow key={category}>
                    <TableCell className="text-muted-foreground">{CATEGORY_LABELS[category]}</TableCell>
                    <TableCell className="text-right tabular-nums">{scoreA ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{scoreB ?? "—"}</TableCell>
                    <TableCell className="text-right"><Delta a={scoreA} b={scoreB} figure={FIGURES[0]!} /></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        <section className="flex flex-col gap-2">
          <h3 className="font-medium">Questions ({questions.length}), les plus grandes pertes d&apos;abord</h3>
          <ol className="flex flex-col gap-2">
            {questions.map((question) => (
              <li key={question.questionId} className="rounded-md border">
                <Collapsible>
                  <CollapsibleTrigger className="flex w-full flex-wrap items-center gap-2 p-3 text-left hover:bg-accent">
                    <span className="w-24 text-right text-sm tabular-nums">{question.a ?? "—"} → {question.b ?? "—"}</span>
                    <span className="w-12 text-right font-medium">
                      {question.delta === null ? "—" : <Delta a={question.a} b={question.b} figure={FIGURES[0]!} />}
                    </span>
                    <span className="text-sm text-muted-foreground tabular-nums">n° {question.position + 1}</span>
                    <Badge variant="secondary">{CATEGORY_LABELS[question.category]}</Badge>
                    {question.holdout && <Badge variant="outline">Contrôle</Badge>}
                    <span className="min-w-0 flex-1 truncate text-sm">{turnsA.get(question.questionId)?.[0]?.turn.question}</span>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="grid gap-3 border-t p-3 md:grid-cols-2">
                    <Side label={`A : ${a.name}`} turns={turnsA.get(question.questionId) ?? []} />
                    <Side label={`B : ${b.name}`} turns={turnsB.get(question.questionId) ?? []} />
                  </CollapsibleContent>
                </Collapsible>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}

function Side({ label, turns }: { label: string; turns: ResultTurn[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {turns.map((turn, index) => (
        <div key={index} className="flex flex-col gap-2">
          {turns.length > 1 && <span className="text-xs font-medium">Tour {index + 1} : {turn.turn.question}</span>}
          <div className="max-h-64 overflow-y-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">{turn.answer || "(réponse vide)"}</div>
          {turn.judge && (
            <ul className="flex flex-col gap-1 text-xs">
              {JUDGE_CRITERIA.map((criterion) => (
                <li key={criterion}><span className="font-medium">{CRITERION_LABELS[criterion]} {turn.judge![criterion].score}/5</span> <span className="text-muted-foreground">{turn.judge![criterion].reason}</span></li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
