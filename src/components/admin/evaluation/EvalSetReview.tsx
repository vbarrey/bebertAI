"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { EvalCategory, EvalQuestionStatus } from "@prisma/client";
import { ArrowLeft, Check, Pencil, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";

import { reviewEvalQuestion } from "@/lib/mutations/admin-evaluation";
import type { EvalQuestionView, EvalSetDetail } from "@/lib/queries/admin-evaluation";
import { CATEGORY_LABELS, TOOL_LABELS } from "@/lib/evaluation/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { SET_STATUS } from "./EvaluationAdmin";
import { EvalRuns } from "./EvalRuns";

const STATUS_LABELS: Record<EvalQuestionStatus, string> = { TO_REVIEW: "À relire", VALIDATED: "Validée", DISCARDED: "Écartée" };
const POLL_INTERVAL_MS = 5000;
const ALL = "ALL";

export function EvalSetReview({ set, showPages }: {
  set: EvalSetDetail;
  // The viewer owns the documents: their thumbnails and files open for them only.
  showPages: boolean;
}) {
  const router = useRouter();
  const [category, setCategory] = useState<EvalCategory | typeof ALL>(ALL);
  const [status, setStatus] = useState<EvalQuestionStatus | typeof ALL>("TO_REVIEW");

  useEffect(() => {
    if (set.status !== "GENERATING") return;
    const timer = setInterval(() => router.refresh(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [set.status, router]);

  const counts = useMemo(() => {
    const result: Record<EvalQuestionStatus, number> = { TO_REVIEW: 0, VALIDATED: 0, DISCARDED: 0 };
    for (const question of set.questions) result[question.status]++;
    return result;
  }, [set.questions]);
  const shown = set.questions.filter((question) =>
    (category === ALL || question.category === category) && (status === ALL || question.status === status));

  return (
    <div className="h-full overflow-y-auto">
      <div className="container flex w-full max-w-5xl flex-col gap-6 p-4">
        <div className="flex flex-col gap-2">
          <Link href="/admin/evaluation" className="flex items-center gap-1 text-sm text-muted-foreground hover:underline">
            <ArrowLeft className="size-4" /> Évaluation
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl">{set.name}</h2>
            <Badge variant={SET_STATUS[set.status].variant}>{SET_STATUS[set.status].label}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {set.sourceName} ({set.user.email}) : {set.questions.length} questions, {counts.VALIDATED} validées,{" "}
            {counts.TO_REVIEW} à relire, {counts.DISCARDED} écartées.{" "}
            <Link href={`/projects/${set.projectId}`} className="underline">Ouvrir le projet du corpus</Link>
          </p>
          {set.status === "GENERATING" && <Progress value={(set.progress / Math.max(set.total, 1)) * 100} aria-label="Questions écrites" />}
          {set.errorMessage && <p className="text-sm text-muted-foreground">{set.errorMessage}</p>}
        </div>

        {set.status === "READY" && <EvalRuns set={set} />}

        <h3 className="font-medium">Questions</h3>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Select value={status} onValueChange={(value) => setStatus(value as typeof status)}>
            <SelectTrigger className="sm:w-48" aria-label="Statut">
              <SelectValue>{status === ALL ? "Tous les statuts" : `${STATUS_LABELS[status]} (${counts[status]})`}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Tous les statuts</SelectItem>
              {(Object.keys(STATUS_LABELS) as EvalQuestionStatus[]).map((value) => (
                <SelectItem key={value} value={value}>{STATUS_LABELS[value]} ({counts[value]})</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={category} onValueChange={(value) => setCategory(value as typeof category)}>
            <SelectTrigger className="sm:w-48" aria-label="Catégorie">
              <SelectValue>{category === ALL ? "Toutes les catégories" : CATEGORY_LABELS[category]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Toutes les catégories</SelectItem>
              {(Object.keys(CATEGORY_LABELS) as EvalCategory[]).map((value) => (
                <SelectItem key={value} value={value}>{CATEGORY_LABELS[value]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucune question avec ces filtres.</p>
        ) : (
          <ol className="flex flex-col gap-4">
            {shown.map((question) => (
              <QuestionCard key={question.id} question={question} documents={set.documents} showPages={showPages} />
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

function QuestionCard({ question, documents, showPages }: {
  question: EvalQuestionView;
  documents: EvalSetDetail["documents"];
  showPages: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [texts, setTexts] = useState(() => question.turns.map(({ question: text, reference }) => ({ question: text, reference })));

  function review(change: Parameters<typeof reviewEvalQuestion>[1], done?: () => void) {
    startTransition(async () => {
      const { error } = await reviewEvalQuestion(question.id, change);
      if (error) toast.error(error);
      else done?.();
    });
  }

  const edit = (index: number, field: "question" | "reference", value: string) =>
    setTexts((current) => current.map((text, i) => (i === index ? { ...text, [field]: value } : text)));

  return (
    <li className="flex flex-col gap-3 rounded-md border p-4" data-status={question.status}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground tabular-nums">n° {question.position + 1}</span>
        <Badge variant="secondary">{CATEGORY_LABELS[question.category]}</Badge>
        {question.holdout && <Badge variant="outline">Contrôle</Badge>}
        <Badge variant={question.status === "DISCARDED" ? "destructive" : "outline"}>{STATUS_LABELS[question.status]}</Badge>
      </div>

      {question.turns.map((turn, index) => (
        <div key={index} className="flex flex-col gap-2">
          {question.turns.length > 1 && <span className="text-xs font-medium text-muted-foreground">Tour {index + 1}</span>}
          {editing ? (
            <>
              <Textarea value={texts[index]!.question} onChange={(event) => edit(index, "question", event.target.value)} aria-label={`Question du tour ${index + 1}`} />
              <Textarea value={texts[index]!.reference} onChange={(event) => edit(index, "reference", event.target.value)} aria-label={`Réponse attendue du tour ${index + 1}`} rows={4} />
            </>
          ) : (
            <>
              <p className="font-medium">{turn.question}</p>
              <p className="text-sm"><span className="text-muted-foreground">Réponse attendue : </span>{turn.reference}</p>
            </>
          )}
          <p className="text-xs text-muted-foreground">
            Outils attendus : {turn.tools.length ? turn.tools.map((tool) => TOOL_LABELS[tool]).join(", ") : "aucun (la recherche initiale suffit)"}
            {" · "}Bloc attendu : {turn.block ?? "aucun imposé"}
          </p>
          {turn.documentIds.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {turn.documentIds.map((id) => (
                <li key={id}>
                  <a
                    href={showPages ? `/api/documents/${id}` : undefined}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 rounded-md border p-1 pr-2 text-xs hover:bg-accent"
                    title={documents[id]?.folder}
                  >
                    {showPages && (
                      // eslint-disable-next-line @next/next/no-img-element -- a small thumbnail of the route, not an optimized asset
                      <img src={`/api/documents/${id}/thumbnail`} alt="" className="size-10 rounded-sm object-cover" loading="lazy" />
                    )}
                    <span className="max-w-64 truncate">{documents[id]?.name ?? "Document supprimé"}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}

      <div className="flex flex-wrap gap-2">
        {editing ? (
          <>
            <Button size="sm" disabled={pending} onClick={() => review({ texts, status: "VALIDATED" }, () => setEditing(false))}>
              <Check /> Enregistrer et valider
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setEditing(false)}>Annuler</Button>
          </>
        ) : (
          <>
            {question.status !== "VALIDATED" && (
              <Button size="sm" disabled={pending} onClick={() => review({ status: "VALIDATED" })}><Check /> Valider</Button>
            )}
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setEditing(true)}><Pencil /> Corriger</Button>
            {question.status !== "DISCARDED" && (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => review({ status: "DISCARDED" })}><X /> Écarter</Button>
            )}
            {question.status !== "TO_REVIEW" && (
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => review({ status: "TO_REVIEW" })}><RotateCcw /> À relire</Button>
            )}
          </>
        )}
      </div>
    </li>
  );
}
