import type { EvalCategory } from "@prisma/client";

import { BLOCK_LANGUAGE, splitBlocks } from "@/lib/ai/blocks";
import type { TokenUsage } from "@/lib/ai/types";
import { citedSources } from "@/lib/ai/chat/citations";

import { JUDGE_CRITERIA, type AutoMeasures, type EvalTurn, type ExcerptTrace, type ResultTurn, type ToolTrace } from "./types";

// Share of a zoom's quoted words found in its excerpt for the zoom to count as pointing at it.
const QUOTE_MATCH = 0.6;

const words = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);

/** The measures of one answered turn that need no judge. */
export function measureTurn({ turn, answer, excerpts, firstPass, tools }: {
  turn: EvalTurn;
  answer: string;
  excerpts: readonly ExcerptTrace[];
  firstPass: number;
  tools: readonly ToolTrace[];
}): AutoMeasures {
  const expected = new Set(turn.documentIds);
  const cited = citedSources(answer, excerpts.length).map((number) => excerpts[number - 1]!);
  const firstExcerpts = excerpts.slice(0, firstPass);
  const rank = firstExcerpts.findIndex((excerpt) => expected.has(excerpt.documentId));
  const distinct = (list: readonly ExcerptTrace[]) => new Set(list.map((excerpt) => excerpt.documentId).filter((id) => expected.has(id))).size;

  const seen = new Set<string>();
  let repeated = 0;
  for (const call of tools) {
    const key = `${call.name}:${JSON.stringify(call.input)}`;
    if (seen.has(key)) repeated++;
    seen.add(key);
  }
  const called = [...new Set(tools.map((call) => call.name))];

  const blocks = splitBlocks(answer, { sourceCount: excerpts.length }).flatMap((segment) => (segment.kind === "block" ? [segment.block] : []));
  const fences = answer.match(new RegExp(String.raw`^ {0,3}\`\`\`${BLOCK_LANGUAGE}`, "gm"))?.length ?? 0;
  const zooms = blocks.flatMap((block) => (block.type === "page_zoom" && block.quote && block.source ? [block] : []));
  const zoomFound = (quote: string, source: number) => {
    const quoted = words(quote);
    const text = new Set(words(excerpts[source - 1]?.text ?? ""));
    return quoted.length > 0 && quoted.filter((word) => text.has(word)).length / quoted.length >= QUOTE_MATCH;
  };

  const markers = [...answer.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1]));

  return {
    retrieval: expected.size === 0 ? null : { expected: expected.size, found: distinct(firstExcerpts), rank: rank < 0 ? null : rank + 1, cited: distinct(cited) },
    tools: { expected: [...turn.tools], called, missing: turn.tools.filter((tool) => !called.includes(tool)), repeated },
    layout: {
      blocks: blocks.map((block) => block.type),
      invalid: fences - blocks.length,
      expectedFound: turn.block ? blocks.some((block) => block.type === turn.block) : null,
      zoomQuoteFound: zooms.length === 0 ? null : zooms.every((zoom) => zoomFound(zoom.quote!, zoom.source!)),
    },
    answer: {
      citations: cited.length,
      invalidCitations: markers.filter((number) => number < 1 || number > excerpts.length).length,
      emoji: /\p{Extended_Pictographic}/u.test(answer),
      empty: answer.trim() === "",
    },
  };
}

const mean = (values: readonly number[]) => (values.length === 0 ? null : values.reduce((total, value) => total + value, 0) / values.length);
const share = (values: readonly boolean[]) => mean(values.map((value) => (value ? 1 : 0)));

/**
 * One turn's score out of 100: the mean of its levels that apply, each from 0 to 1 — retrieval (expected pages in the
 * first pass), tools, layout, answer (faithfulness, correctness, completeness) as the judge marked them.
 */
export function turnScore({ measures, judge }: Pick<ResultTurn, "measures" | "judge">): number | null {
  const levels = [
    measures.retrieval && measures.retrieval.found / measures.retrieval.expected,
    judge && (judge.tools.score - 1) / 4,
    judge && (judge.layout.score - 1) / 4,
    judge && ((judge.faithfulness.score + judge.correctness.score + judge.completeness.score) / 3 - 1) / 4,
  ].filter((level): level is number => level !== null);
  const score = mean(levels);
  return score === null ? null : Math.round(score * 100);
}

export type RunSummary = {
  questions: number;
  turns: number;
  failed: number;
  score: number | null;
  retrieval: { recall: number | null; mrr: number | null; cited: number | null };
  tools: { expectedCalled: number | null; callsPerTurn: number | null; repeated: number; judge: number | null };
  layout: { valid: number | null; expectedBlock: number | null; zoomQuote: number | null; judge: number | null };
  answer: { faithfulness: number | null; correctness: number | null; completeness: number | null; styleIssues: number };
  byCategory: Partial<Record<EvalCategory, { questions: number; score: number | null }>>;
  // What the run cost: the answers (generation model) and the judging (batch); dollars null for an unknown price.
  cost?: { answers: { usage: TokenUsage; dollars: number | null }; judge: { usage: TokenUsage; dollars: number | null } };
};

/** The figures of a run, from its results; a failed question counts in `failed` only. */
export function summarize(results: readonly { category: EvalCategory; turns: ResultTurn[] | null }[]): RunSummary {
  const answered = results.filter((result): result is { category: EvalCategory; turns: ResultTurn[] } => result.turns !== null);
  const turns = answered.flatMap((result) => result.turns);
  const retrieval = turns.flatMap((turn) => (turn.measures.retrieval ? [turn.measures.retrieval] : []));
  const judged = turns.flatMap((turn) => (turn.judge ? [turn.judge] : []));
  const mark = (criterion: (typeof JUDGE_CRITERIA)[number]) => mean(judged.map((judge) => judge[criterion].score));
  const scores = (list: readonly ResultTurn[]) => mean(list.flatMap((turn) => turnScore(turn) ?? []));
  const withTools = turns.filter((turn) => turn.measures.tools.expected.length > 0);

  const byCategory: RunSummary["byCategory"] = {};
  for (const result of answered) {
    const entry = byCategory[result.category] ?? { questions: 0, score: null };
    byCategory[result.category] = { questions: entry.questions + 1, score: null };
  }
  for (const category of Object.keys(byCategory) as EvalCategory[]) {
    const score = scores(answered.filter((result) => result.category === category).flatMap((result) => result.turns));
    byCategory[category]!.score = score === null ? null : Math.round(score);
  }

  const score = scores(turns);
  return {
    questions: answered.length,
    turns: turns.length,
    failed: results.length - answered.length,
    score: score === null ? null : Math.round(score),
    retrieval: {
      recall: mean(retrieval.map((r) => r.found / r.expected)),
      mrr: mean(retrieval.map((r) => (r.rank ? 1 / r.rank : 0))),
      cited: mean(retrieval.map((r) => r.cited / r.expected)),
    },
    tools: {
      expectedCalled: share(withTools.map((turn) => turn.measures.tools.missing.length === 0)),
      callsPerTurn: mean(turns.map((turn) => turn.tools.length)),
      repeated: turns.reduce((total, turn) => total + turn.measures.tools.repeated, 0),
      judge: mark("tools"),
    },
    layout: {
      valid: share(turns.filter((turn) => turn.measures.layout.blocks.length + turn.measures.layout.invalid > 0).map((turn) => turn.measures.layout.invalid === 0)),
      expectedBlock: share(turns.flatMap((turn) => (turn.measures.layout.expectedFound === null ? [] : [turn.measures.layout.expectedFound]))),
      zoomQuote: share(turns.flatMap((turn) => (turn.measures.layout.zoomQuoteFound === null ? [] : [turn.measures.layout.zoomQuoteFound]))),
      judge: mark("layout"),
    },
    answer: {
      faithfulness: mark("faithfulness"),
      correctness: mark("correctness"),
      completeness: mark("completeness"),
      styleIssues: turns.filter((turn) => turn.measures.answer.emoji || turn.measures.answer.empty || turn.measures.answer.invalidCitations > 0).length,
    },
    byCategory,
  };
}
