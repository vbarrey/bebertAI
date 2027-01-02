"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { EvalSetStatus } from "@prisma/client";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { createEvalSet, deleteEvalSet } from "@/lib/mutations/admin-evaluation";
import type { EvalSetSummary } from "@/lib/queries/admin-evaluation";
import { CORPUS_SIZE, HOLDOUT_SIZE, QUESTION_PLAN } from "@/lib/evaluation/corpus";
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
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const QUESTIONS = Object.values(QUESTION_PLAN).reduce((total, count) => total + count, 0);
const POLL_INTERVAL_MS = 5000;
const DEFAULT_SOURCE = "Documents et photos de la seconde guerre mondiale";

export const SET_STATUS: Record<EvalSetStatus, { label: string; variant: "outline" | "secondary" | "destructive" }> = {
  GENERATING: { label: "Questions en cours d'écriture", variant: "secondary" },
  READY: { label: "Prêt", variant: "outline" },
  FAILED: { label: "Erreur", variant: "destructive" },
};

type Source = { id: string; name: string; owner: string; documents: number };

export function EvaluationAdmin({ sets, sources }: { sets: EvalSetSummary[]; sources: Source[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState("");
  const [sourceId, setSourceId] = useState(() => (sources.find((source) => source.name === DEFAULT_SOURCE) ?? sources[0])?.id ?? "");

  const generating = sets.some((set) => set.status === "GENERATING");
  useEffect(() => {
    if (!generating) return;
    const timer = setInterval(() => router.refresh(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [generating, router]);

  function create() {
    startTransition(async () => {
      const { error } = await createEvalSet(name, sourceId);
      if (error) toast.error(error);
      else {
        setName("");
        toast.success("Corpus tiré : Claude Opus écrit les questions.");
      }
    });
  }

  function remove(setId: string) {
    startTransition(async () => {
      const { error } = await deleteEvalSet(setId);
      if (error) toast.error(error);
    });
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="container flex w-full max-w-6xl flex-col gap-8 p-4">
        <h2 className="text-xl">Évaluation</h2>

        <p className="text-sm text-muted-foreground">
          Un jeu d&apos;évaluation tire {CORPUS_SIZE} documents d&apos;une source (3 pages de 100 dossiers, répartis dans
          l&apos;arborescence), puis Claude Opus 5.5 écrit {QUESTIONS} questions sur ces pages : faits, questions vagues,
          synthèses, chronologies, images, questions sans réponse et conversations avec relances. Relisez-les avant la
          première évaluation : validez, corrigez ou écartez chacune. {HOLDOUT_SIZE} questions sont gardées pour le
          contrôle.
        </p>

        <section className="space-y-3">
          <h3 className="font-medium">Nouveau jeu</h3>
          {sources.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune source : ajoutez un dossier Google Drive dans la base de connaissance.</p>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Nom du jeu" maxLength={60} className="sm:max-w-60" aria-label="Nom du jeu" />
              <Select value={sourceId} onValueChange={setSourceId}>
                <SelectTrigger className="sm:max-w-md" aria-label="Source">
                  <SelectValue placeholder="Source" />
                </SelectTrigger>
                <SelectContent>
                  {sources.map((source) => (
                    <SelectItem key={source.id} value={source.id}>
                      {source.name} ({source.documents} documents, {source.owner})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button disabled={pending || !name.trim() || !sourceId}>Tirer le corpus et écrire les questions</Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Créer le jeu « {name.trim()} » ?</AlertDialogTitle>
                    <AlertDialogDescription>
                      {CORPUS_SIZE} documents sont tirés au hasard et forment un projet « Évaluation : {name.trim()} » de leur
                      propriétaire. Claude Opus 5.5 écrit ensuite {QUESTIONS} questions : environ 170 appels payants, quelques
                      dollars, une dizaine de minutes.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Annuler</AlertDialogCancel>
                    <AlertDialogAction onClick={create}>Créer</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          )}
        </section>

        <section className="space-y-3">
          <h3 className="font-medium">Jeux d&apos;évaluation</h3>
          {sets.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucun jeu pour l&apos;instant.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nom</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>État</TableHead>
                  <TableHead className="text-right">Documents</TableHead>
                  <TableHead className="text-right">Validées</TableHead>
                  <TableHead className="text-right">À relire</TableHead>
                  <TableHead className="text-right">Écartées</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {sets.map((set) => (
                  <TableRow key={set.id}>
                    <TableCell className="font-medium">
                      <Link href={`/admin/evaluation/${set.id}`} className="hover:underline">{set.name}</Link>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{set.sourceName} ({set.user.email})</TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <Badge variant={SET_STATUS[set.status].variant}>{SET_STATUS[set.status].label}</Badge>
                        {set.status === "GENERATING" && <Progress value={(set.progress / Math.max(set.total, 1)) * 100} aria-label="Questions écrites" />}
                        {set.errorMessage && <span className="text-xs text-muted-foreground">{set.errorMessage}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{set.documents}</TableCell>
                    <TableCell className="text-right tabular-nums">{set.questions.VALIDATED}</TableCell>
                    <TableCell className="text-right tabular-nums">{set.questions.TO_REVIEW}</TableCell>
                    <TableCell className="text-right tabular-nums">{set.questions.DISCARDED}</TableCell>
                    <TableCell className="text-right">
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button variant="ghost" size="icon" disabled={pending} aria-label={`Supprimer ${set.name}`}>
                            <Trash2 />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Supprimer le jeu « {set.name} » ?</AlertDialogTitle>
                            <AlertDialogDescription>
                              Ses questions, relues ou non, et son projet sont supprimés. Les documents restent.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Annuler</AlertDialogCancel>
                            <AlertDialogAction onClick={() => remove(set.id)}>Supprimer</AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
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
