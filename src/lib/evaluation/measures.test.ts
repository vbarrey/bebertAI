import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { defaultPipelineParameters } from "@/lib/pipeline/default";
import { PipelineParametersSchema } from "@/lib/pipeline/parameters";

import { compareRuns } from "./compare";
import { usageCost } from "./cost";
import { measureTurn, summarize, turnScore } from "./measures";
import { applyOverrides, deepMerge } from "./overrides";
import { selectQuestions } from "./run";
import type { EvalTurn, ExcerptTrace, JudgeMarks, ResultTurn } from "./types";

const excerpt = (number: number, documentId: string, text = ""): ExcerptTrace => ({ number, documentId, documentName: documentId, page: null, text });
const turn = (overrides: Partial<EvalTurn> = {}): EvalTurn => ({ question: "Q ?", reference: "R.", documentIds: ["a"], tools: [], block: null, ...overrides });
const marks = (score: number): JudgeMarks => ({
  tools: { score, reason: "" }, layout: { score, reason: "" }, faithfulness: { score, reason: "" }, correctness: { score, reason: "" }, completeness: { score, reason: "" },
});

describe("measureTurn", () => {
  it("finds the expected pages in the first pass, their rank, and those cited", () => {
    const measures = measureTurn({
      turn: turn({ documentIds: ["a", "b"] }),
      answer: "Le 12 mai [2]. Voir aussi [9].",
      excerpts: [excerpt(1, "x"), excerpt(2, "a"), excerpt(3, "b")],
      firstPass: 2,
      tools: [],
    });

    assert.deepEqual(measures.retrieval, { expected: 2, found: 1, rank: 2, cited: 1 });
    assert.equal(measures.answer.citations, 1);
    assert.equal(measures.answer.invalidCitations, 1);
  });

  it("counts missing and repeated tool calls", () => {
    const { tools } = measureTurn({
      turn: turn({ tools: ["search_image"] }),
      answer: "",
      excerpts: [],
      firstPass: 0,
      tools: [{ name: "search", input: { requete: "x" } }, { name: "search", input: { requete: "x" } }],
    });

    assert.deepEqual(tools, { expected: ["search_image"], called: ["search"], missing: ["search_image"], repeated: 1 });
  });

  it("reads the blocks, the expected one, invalid ones and whether a zoom quotes its excerpt", () => {
    const zoom = '```bebert-block\n{"type":"page_zoom","source":1,"quote":"Tiger II Muster vernichtet"}\n```';
    const broken = "```bebert-block\n{\"type\":\"timeline\"}\n```";
    const { layout } = measureTurn({
      turn: turn({ block: "page_zoom" }),
      answer: `Voici.\n${zoom}\n${broken}`,
      excerpts: [excerpt(1, "a", "Tiger II: 1. Muster durch Luftschäden vernichtet.")],
      firstPass: 1,
      tools: [],
    });

    assert.deepEqual(layout, { blocks: ["page_zoom"], invalid: 1, expectedFound: true, zoomQuoteFound: true });
  });

  it("has no retrieval measure for a question the corpus does not answer", () => {
    assert.equal(measureTurn({ turn: turn({ documentIds: [] }), answer: "Rien.", excerpts: [], firstPass: 0, tools: [] }).retrieval, null);
  });
});

describe("turnScore and summarize", () => {
  const result = (found: number, score: number): ResultTurn => ({
    turn: turn(),
    answer: "x",
    excerpts: [],
    firstPass: 0,
    tools: [],
    durationMs: 1,
    measures: measureTurn({ turn: turn(), answer: "x", excerpts: found ? [excerpt(1, "a")] : [], firstPass: found, tools: [] }),
    judge: marks(score),
  });

  it("scores a turn from its retrieval and the judge's marks", () => {
    assert.equal(turnScore(result(1, 5)), 100);
    assert.equal(turnScore(result(0, 1)), 0);
    assert.equal(turnScore(result(1, 3)), 63);
  });

  it("sums a run up, failed questions apart", () => {
    const summary = summarize([
      { category: "FACT", turns: [result(1, 5)] },
      { category: "CONVERSATION", turns: [result(0, 3), result(1, 3)] },
      { category: "FACT", turns: null },
    ]);

    assert.equal(summary.questions, 2);
    assert.equal(summary.turns, 3);
    assert.equal(summary.failed, 1);
    assert.equal(summary.retrieval.recall, 2 / 3);
    assert.deepEqual(summary.byCategory.FACT, { questions: 1, score: 100 });
    assert.equal(summary.answer.correctness, 11 / 3);
  });
});

describe("overrides", () => {
  it("merges objects and replaces values and lists", () => {
    assert.deepEqual(deepMerge({ a: { b: 1, c: [1] }, d: 1 }, { a: { c: [2] }, e: 2 }), { a: { b: 1, c: [2] }, d: 1, e: 2 });
  });

  it("checks the variant like a saved pipeline", () => {
    const pipeline = PipelineParametersSchema.parse(defaultPipelineParameters);
    const variant = applyOverrides(pipeline, '{"retrieval": {"topK": 8}}');

    assert.ok("parameters" in variant && variant.parameters.retrieval.topK === 8);
    assert.ok("error" in applyOverrides(pipeline, "{pas du json"));
    assert.ok("error" in applyOverrides(pipeline, "[1]"));
    assert.ok("error" in applyOverrides(pipeline, '{"retrieval": {"topK": "huit"}}'));
    assert.ok("error" in applyOverrides(pipeline, '{"chunking": {"chunkSize": 500}}'));
  });
});

describe("selectQuestions", () => {
  const questions = Array.from({ length: 60 }, (_, i) => ({ id: `q${i}`, position: 59 - i, holdout: i % 4 === 0 }));

  it("splits work and control questions, and always draws the same quick 40", () => {
    assert.equal(selectQuestions(questions, "ALL").length, 60);
    assert.equal(selectQuestions(questions, "HOLDOUT").length, 15);
    assert.ok(selectQuestions(questions, "TRAIN").every((question) => !question.holdout));
    assert.deepEqual(selectQuestions(questions, "QUICK"), selectQuestions([...questions].reverse(), "QUICK"));
    assert.equal(selectQuestions(questions, "QUICK").length, 40);
  });
});

describe("compareRuns", () => {
  const scored = (score: number, question = "Q ?"): ResultTurn[] => [{
    turn: turn({ question, documentIds: [] }), answer: "x", excerpts: [], firstPass: 0, tools: [], durationMs: 1,
    measures: measureTurn({ turn: turn({ documentIds: [] }), answer: "x", excerpts: [], firstPass: 0, tools: [] }),
    judge: marks(score),
  }];
  const result = (id: string, holdout: boolean, turns: ResultTurn[] | null) => ({ questionId: id, position: Number(id.slice(1)), category: "FACT" as const, holdout, turns });

  it("pairs the questions asked the same way and counts work and control apart", () => {
    const { questions, work, control, changed } = compareRuns(
      [result("q1", false, scored(3)), result("q2", false, scored(4)), result("q3", true, scored(5)), result("q4", false, scored(3, "Avant"))],
      [result("q1", false, scored(5)), result("q2", false, scored(4)), result("q3", true, scored(3)), result("q4", false, scored(5, "Après")), result("q5", false, scored(5))],
    );

    assert.equal(changed, 1);
    assert.deepEqual(questions.map((question) => question.questionId), ["q3", "q2", "q1"]);
    assert.deepEqual(work, { questions: 2, better: 1, worse: 0, same: 1, meanDelta: 25 });
    assert.deepEqual(control, { questions: 1, better: 0, worse: 1, same: 0, meanDelta: -50 });
  });
});

describe("usageCost", () => {
  it("prices input, cache writes and reads, output, and halves a batch", () => {
    const usage = { input: 1_000_000, cacheWrite: 1_000_000, cacheRead: 1_000_000, output: 1_000_000 };
    assert.equal(usageCost("claude-sonnet-4-6", usage), 3 + 3.75 + 0.3 + 15);
    assert.equal(usageCost("claude-opus-5-5", usage, { batch: true }), (4 + 5 + 0.2 + 20) / 2);
    assert.equal(usageCost("modele-inconnu", usage), null);
  });
});
