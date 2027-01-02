"use server";

// The admins' evaluation actions (docs/superpowers/specs/2027-01-02-evaluation-design.md). Each export starts with
// requireAdmin.

import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { DocumentScope, EvalQuestionStatus, IndexingStatus, Prisma } from "@prisma/client";
import { z } from "zod";

import { CORPUS_SIZE, QUESTION_PLAN, sampleCorpus, seededRandom } from "@/lib/evaluation/corpus";
import { EvalTurnsSchema } from "@/lib/evaluation/types";
import { prisma } from "@/lib/prisma";
import { enqueueEvalSetGeneration } from "@/lib/queue/evaluation";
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
