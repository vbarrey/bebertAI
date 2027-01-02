// Shared by the evaluation pages and the worker: keep it free of server imports.
import { z } from "zod";
import type { EvalCategory } from "@prisma/client";

import { BLOCK_TYPES } from "@/lib/ai/blocks";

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
