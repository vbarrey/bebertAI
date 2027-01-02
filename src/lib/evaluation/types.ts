// Shared by the evaluation pages and the worker: keep it free of server imports.
import { z } from "zod";
import type { EvalCategory } from "@prisma/client";

import { BLOCK_TYPES } from "@/lib/ai/blocks";
import type { TokenUsage } from "@/lib/ai/types";

// The agent tools a question can expect (the others show files or check blocks).
export const EVAL_TOOLS = ["search", "search_image", "list_documents", "read_document"] as const;

/** One turn of a question: what is asked and what a good answer holds. */
export const EvalTurnSchema = z.object({
  question: z.string().trim().min(1).max(1000),
  // The expected answer, short, from the pages.
  reference: z.string().trim().min(1).max(3000),
  // The pages carrying the answer; none for a question the corpus does not answer.
  documentIds: z.array(z.string().min(1)).max(10),
  // The tools a good answer calls: often none, the first pass finding the pages.
  tools: z.array(z.enum(EVAL_TOOLS)),
  // The block a good answer shows; null: none required.
  block: z.enum(BLOCK_TYPES).nullable(),
});

export type EvalTurn = z.infer<typeof EvalTurnSchema>;

export const EvalTurnsSchema = z.array(EvalTurnSchema).min(1).max(3);

export const CATEGORY_LABELS: Record<EvalCategory, string> = {
  FACT: "Fait précis",
  VAGUE: "Question vague",
  SYNTHESIS: "Synthèse",
  TIMELINE: "Chronologie",
  IMAGES: "Images",
  NO_ANSWER: "Sans réponse",
  CONVERSATION: "Conversation",
};

export const TOOL_LABELS: Record<(typeof EVAL_TOOLS)[number], string> = {
  search: "recherche",
  search_image: "recherche d'images",
  list_documents: "liste des documents",
  read_document: "lecture d'un document",
};

/** A tool call of the agent, as it asked it. */
export type ToolTrace = { name: string; input: Record<string, unknown> };

/** An excerpt given to the model, by its number in the answer, with its whole text. */
export type ExcerptTrace = { number: number; documentId: string; documentName: string; page: number | null; text: string };

/** What is measured without the judge. Null parts do not apply to the turn (no expected page, no zoom…). */
export type AutoMeasures = {
  // The expected pages among the first pass excerpts (found, and rank of the first), and among the cited ones.
  retrieval: { expected: number; found: number; rank: number | null; cited: number } | null;
  tools: { expected: string[]; called: string[]; missing: string[]; repeated: number };
  layout: { blocks: string[]; invalid: number; expectedFound: boolean | null; zoomQuoteFound: boolean | null };
  answer: { citations: number; invalidCitations: number; emoji: boolean; empty: boolean };
};

export const JUDGE_CRITERIA = ["tools", "layout", "faithfulness", "correctness", "completeness"] as const;
export type JudgeCriterion = (typeof JUDGE_CRITERIA)[number];
// 1 to 5, with the judge's reason in French.
export type JudgeMarks = Record<JudgeCriterion, { score: number; reason: string }>;

export const CRITERION_LABELS: Record<JudgeCriterion, string> = {
  tools: "Outils",
  layout: "Mise en page",
  faithfulness: "Fidélité aux extraits",
  correctness: "Exactitude",
  completeness: "Complétude",
};

export type ResultTurn = {
  // The turn as it was asked: a question corrected later does not change a past result.
  turn: EvalTurn;
  answer: string;
  // The excerpts of the answer: the first `firstPass` are the search before the agent, the others its tools'.
  excerpts: ExcerptTrace[];
  firstPass: number;
  tools: ToolTrace[];
  durationMs: number;
  // The tokens of the answer's generation requests (Anthropic); missing on the runs before it was counted.
  usage?: TokenUsage;
  measures: AutoMeasures;
  judge: JudgeMarks | null;
};

export const SCOPE_LABELS = {
  ALL: "Toutes les questions validées",
  TRAIN: "Questions de travail (hors contrôle)",
  HOLDOUT: "Questions de contrôle",
  QUICK: "Rapide : 40 questions de travail",
} as const;

// Measured on a run of 97 questions (158 answers, Sonnet 4.6, prompt caching): 3.73 $ of answers, 2.74 $ of judging
// (Opus 5.5 in a batch at half price). Without the cache an answer cost about twice as much.
const DOLLARS_PER_TURN = 0.025;
const DOLLARS_PER_QUESTION = 0.03;

/** About what a run costs, in dollars. */
export function estimateRunCost(questions: number, turns: number): number {
  return Math.round(turns * DOLLARS_PER_TURN + questions * DOLLARS_PER_QUESTION);
}
