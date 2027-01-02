"use server";

// The admins' evaluation actions (docs/superpowers/specs/2027-01-02-evaluation-design.md). Each export starts with
// requireAdmin.

import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { DocumentScope, EvalQuestionStatus, EvalRunScope, IndexingStatus, JobStatus, Prisma } from "@prisma/client";
import { z } from "zod";

import { CORPUS_SIZE, QUESTION_PLAN, sampleCorpus, seededRandom } from "@/lib/evaluation/corpus";
import { applyOverrides } from "@/lib/evaluation/overrides";
import { EvalTurnsSchema } from "@/lib/evaluation/types";
import { getPipelineConfig, updatePipelineParameters } from "@/lib/pipeline/runtime";
import { getJudgeClient } from "@/lib/evaluation/generate";
import type { RunSummary } from "@/lib/evaluation/measures";
import { proposeImprovements, type Proposals } from "@/lib/evaluation/propose";
import type { ResultTurn } from "@/lib/evaluation/types";
import { prisma } from "@/lib/prisma";
import { enqueueEvalRun, enqueueEvalSetGeneration } from "@/lib/queue/evaluation";
import { requireAdmin } from "@/lib/session";

type Result = { error?: string };

// Under this, the questions would come from a handful of folders.
const MIN_CORPUS = 30;
const PAGE = "/admin/evaluation";

/** Draws the corpus of a new set from a source, as a project of the source's owner, and queues its questions. */
export async function createEvalSet(name: string, sourceId: string): Promise<Result & { setId?: string }> {
  await requireAdmin();

  const setName = typeof name === "string" ? name.trim() : "";
  if (!setName || setName.length > 60) return { error: "Donnez un nom de 1 à 60 caractères." };
  if (typeof sourceId !== "string") return { error: "Source invalide." };

  const source = await prisma.knowledgeSource.findUnique({ where: { id: sourceId }, select: { userId: true, name: true } });
  if (!source) return { error: "Cette source n'existe plus." };

  const candidates = await prisma.document.findMany({
    where: { sourceId, indexingStatus: IndexingStatus.PROCESSED, NOT: { emptyContent: true }, chunks: { some: {} } },
    select: { id: true, sourcePath: true },
  });
  const documentIds = sampleCorpus(candidates, seededRandom(randomInt(2 ** 31)), { size: CORPUS_SIZE }).flatMap((folder) => folder.documentIds);
  if (documentIds.length < MIN_CORPUS) {
    return { error: `La source n'a que ${documentIds.length} document(s) indexé(s) avec du contenu : il en faut au moins ${MIN_CORPUS}.` };
  }

  try {
    const set = await prisma.evalSet.create({
      data: {
        name: setName,
        sourceName: source.name,
        total: Object.values(QUESTION_PLAN).reduce((total, count) => total + count, 0),
        user: { connect: { id: source.userId } },
        project: {
          create: {
            userId: source.userId,
            name: `Évaluation : ${setName}`,
            description: "Corpus de l'évaluation (Administration > Évaluation). Le supprimer supprime ses questions.",
            documentScope: DocumentScope.SELECTION,
            documents: { createMany: { data: documentIds.map((documentId) => ({ documentId })) } },
          },
        },
      },
    });
    await enqueueEvalSetGeneration(set.id);
    revalidatePath(PAGE);
    return { setId: set.id };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { error: `Le propriétaire de la source a déjà un projet « Évaluation : ${setName} » : choisissez un autre nom.` };
    }
    console.error("Evaluation set not created:", error);
    return { error: "Le jeu n'a pas pu être créé (file d'attente injoignable ?)." };
  }
}

/** Deletes a set with its project and questions; the documents stay. */
export async function deleteEvalSet(setId: string): Promise<Result> {
  await requireAdmin();

  const set = typeof setId === "string" ? await prisma.evalSet.findUnique({ where: { id: setId }, select: { projectId: true } }) : null;
  if (!set) return { error: "Ce jeu n'existe plus." };

  await prisma.project.delete({ where: { id: set.projectId } });
  revalidatePath(PAGE);
  return {};
}

const ReviewSchema = z.object({
  status: z.enum(EvalQuestionStatus).optional(),
  // The text of each turn, corrected: the expected pages, tools and block stay.
  texts: z.array(z.object({ question: z.string(), reference: z.string() })).optional(),
});

/** The review of a question: validated, discarded or back to review, and its turns' text corrected. */
export async function reviewEvalQuestion(questionId: string, review: z.input<typeof ReviewSchema>): Promise<Result> {
  await requireAdmin();

  const parsed = ReviewSchema.safeParse(review);
  const question = typeof questionId === "string" ? await prisma.evalQuestion.findUnique({ where: { id: questionId } }) : null;
  if (!parsed.success || !question) return { error: "Question introuvable ou modification invalide." };

  const { status, texts } = parsed.data;
  let turns: Prisma.InputJsonValue | undefined;
  if (texts) {
    const current = EvalTurnsSchema.parse(question.turns);
    const corrected = EvalTurnsSchema.safeParse(current.map((turn, index) => ({ ...turn, ...texts[index] })));
    if (texts.length !== current.length || !corrected.success) return { error: "Chaque tour a besoin d'une question et d'une réponse attendue." };
    turns = corrected.data;
  }

  await prisma.evalQuestion.update({ where: { id: questionId }, data: { status, turns } });
  revalidatePath(`${PAGE}/${question.setId}`);
  return {};
}

/** Queues an evaluation of the set's validated questions (of `scope`), with the pipeline and the JSON changes over it. */
export async function createEvalRun(setId: string, input: { name: string; scope: EvalRunScope; overrides: string }): Promise<Result & { runId?: string }> {
  await requireAdmin();

  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80) return { error: "Donnez un nom de 1 à 80 caractères." };
  if (!Object.values(EvalRunScope).includes(input.scope)) return { error: "Sélection de questions invalide." };
  const set = typeof setId === "string" ? await prisma.evalSet.findUnique({ where: { id: setId }, select: { status: true } }) : null;
  if (!set) return { error: "Ce jeu n'existe plus." };
  if (set.status !== "READY") return { error: "Les questions du jeu ne sont pas encore écrites." };
  if (await prisma.evalQuestion.count({ where: { setId, status: EvalQuestionStatus.VALIDATED } }) === 0) {
    return { error: "Aucune question validée : relisez les questions d'abord." };
  }

  const variant = applyOverrides((await getPipelineConfig()).parameters, typeof input.overrides === "string" ? input.overrides : "");
  if ("error" in variant) return { error: variant.error };

  const run = await prisma.evalRun.create({
    data: {
      setId,
      name,
      scope: input.scope,
      overrides: variant.overrides as Prisma.InputJsonValue,
      parameters: variant.parameters as Prisma.InputJsonValue,
      total: 0,
    },
  });
  try {
    await enqueueEvalRun(run.id);
  } catch (error) {
    console.error("Evaluation run not queued:", error);
    await prisma.evalRun.delete({ where: { id: run.id } });
    return { error: "L'évaluation n'a pas pu être lancée (file d'attente injoignable)." };
  }
  revalidatePath(`${PAGE}/${setId}`);
  return { runId: run.id };
}

/** Stops a queued or running evaluation after the questions being answered; its results so far are kept. */
export async function cancelEvalRun(runId: string): Promise<Result> {
  await requireAdmin();

  const run = typeof runId === "string" ? await prisma.evalRun.findUnique({ where: { id: runId }, select: { setId: true, status: true } }) : null;
  if (!run) return { error: "Cette évaluation n'existe plus." };
  if (run.status === JobStatus.QUEUED || run.status === JobStatus.RUNNING) {
    await prisma.evalRun.update({ where: { id: runId }, data: { status: JobStatus.CANCELLED } });
  }
  revalidatePath(`${PAGE}/${run.setId}`);
  return {};
}

/** Deletes an evaluation and its results; not while it runs (stop it first). */
export async function deleteEvalRun(runId: string): Promise<Result> {
  await requireAdmin();

  const run = typeof runId === "string" ? await prisma.evalRun.findUnique({ where: { id: runId }, select: { setId: true, status: true } }) : null;
  if (!run) return { error: "Cette évaluation n'existe plus." };
  if (run.status === JobStatus.QUEUED || run.status === JobStatus.RUNNING) return { error: "Arrêtez l'évaluation avant de la supprimer." };
  await prisma.evalRun.delete({ where: { id: runId } });
  revalidatePath(`${PAGE}/${run.setId}`);
  return {};
}

/**
 * Claude Opus reads a finished run (its work questions only: the control ones stay unseen) and proposes variants to
 * test; kept on the run. A minute or two.
 */
export async function proposeEvalImprovements(runId: string): Promise<Result & { proposals?: Proposals }> {
  await requireAdmin();

  const run = typeof runId === "string"
    ? await prisma.evalRun.findUnique({
      where: { id: runId },
      select: { setId: true, status: true, summary: true, results: { select: { turns: true, error: true, question: { select: { id: true, position: true, category: true, holdout: true } } } } },
    })
    : null;
  if (!run) return { error: "Cette évaluation n'existe plus." };
  if (run.status !== JobStatus.COMPLETED || !run.summary) return { error: "Attendez la fin de l'évaluation." };

  try {
    const proposals = await proposeImprovements(
      await getJudgeClient(),
      run.summary as RunSummary,
      (await getPipelineConfig()).parameters,
      run.results.map((result) => ({
        questionId: result.question.id,
        position: result.question.position,
        category: result.question.category,
        holdout: result.question.holdout,
        turns: result.error ? null : result.turns as ResultTurn[],
      })),
    );
    await prisma.evalRun.update({ where: { id: runId }, data: { proposals: proposals as Prisma.InputJsonValue } });
    revalidatePath(`${PAGE}/${run.setId}/runs/${runId}`);
    return { proposals };
  } catch (error) {
    console.error("Evaluation proposals failed:", error);
    return { error: `Claude Opus n'a pas pu proposer d'amélioration : ${error instanceof Error ? error.message : "erreur inconnue"}` };
  }
}

/** Writes a run's variant over the current pipeline and saves it: what the chat uses from the next question. */
export async function applyEvalRunToPipeline(runId: string): Promise<Result> {
  await requireAdmin();

  const run = typeof runId === "string" ? await prisma.evalRun.findUnique({ where: { id: runId }, select: { overrides: true } }) : null;
  if (!run) return { error: "Cette évaluation n'existe plus." };

  const variant = applyOverrides((await getPipelineConfig()).parameters, JSON.stringify(run.overrides));
  if ("error" in variant) return { error: variant.error };
  if (Object.keys(variant.overrides).length === 0) return { error: "Cette évaluation utilisait le pipeline tel quel : rien à appliquer." };

  try {
    await updatePipelineParameters(variant.parameters);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Impossible d'enregistrer le pipeline." };
  }
  revalidatePath("/", "layout");
  return {};
}
