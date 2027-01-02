import type { EvalCategory } from "@prisma/client";

import { turnScore } from "./measures";
import type { ResultTurn } from "./types";

// A question's score moving less than this between two runs is the judge's noise, not a change.
export const SAME_SCORE = 5;

export type RunResult = { questionId: string; position: number; category: EvalCategory; holdout: boolean; turns: ResultTurn[] | null };

export type ComparedQuestion = {
  questionId: string;
  position: number;
  category: EvalCategory;
  holdout: boolean;
  a: number | null;
  b: number | null;
  delta: number | null;
};

export type SplitComparison = { questions: number; better: number; worse: number; same: number; meanDelta: number | null };

/** The mean of a question's turn scores; null when it failed or nothing was scored. */
export function questionScore(turns: ResultTurn[] | null): number | null {
  const scores = (turns ?? []).flatMap((turn) => turnScore(turn) ?? []);
  return scores.length === 0 ? null : Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
}

// The turns as they were asked: a question corrected between two runs is not compared.
const asked = (turns: ResultTurn[]) => JSON.stringify(turns.map(({ turn }) => turn));

/**
 * Two runs question by question: only the questions both answered, asked the same way; the work and control
 * questions counted apart (better, worse, same within SAME_SCORE), biggest losses first.
 */
export function compareRuns(a: readonly RunResult[], b: readonly RunResult[]): {
  questions: ComparedQuestion[];
  work: SplitComparison;
  control: SplitComparison;
  // Questions of both runs left out: corrected in between.
  changed: number;
} {
  const byId = new Map(b.map((result) => [result.questionId, result]));
  const questions: ComparedQuestion[] = [];
  let changed = 0;

  for (const left of a) {
    const right = byId.get(left.questionId);
    if (!right) continue;
    if (left.turns && right.turns && asked(left.turns) !== asked(right.turns)) {
      changed++;
      continue;
    }
    const scoreA = questionScore(left.turns);
    const scoreB = questionScore(right.turns);
    questions.push({
      questionId: left.questionId,
      position: left.position,
      category: left.category,
      holdout: left.holdout,
      a: scoreA,
      b: scoreB,
      delta: scoreA === null || scoreB === null ? null : scoreB - scoreA,
    });
  }

  const split = (list: ComparedQuestion[]): SplitComparison => {
    const deltas = list.flatMap((question) => (question.delta === null ? [] : [question.delta]));
    return {
      questions: list.length,
      better: deltas.filter((delta) => delta >= SAME_SCORE).length,
      worse: deltas.filter((delta) => delta <= -SAME_SCORE).length,
      same: deltas.filter((delta) => Math.abs(delta) < SAME_SCORE).length,
      meanDelta: deltas.length === 0 ? null : deltas.reduce((total, delta) => total + delta, 0) / deltas.length,
    };
  };

  questions.sort((x, y) => (x.delta ?? 0) - (y.delta ?? 0) || x.position - y.position);
  return {
    questions,
    work: split(questions.filter((question) => !question.holdout)),
    control: split(questions.filter((question) => question.holdout)),
    changed,
  };
}
