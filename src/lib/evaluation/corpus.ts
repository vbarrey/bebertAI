import type { EvalCategory } from "@prisma/client";

// 300 pages: 100 archive folders of 3 pages, so that a question can span pages (synthesis, timeline, follow-ups).
export const CORPUS_FOLDERS = 100;
export const PAGES_PER_FOLDER = 3;
export const CORPUS_SIZE = CORPUS_FOLDERS * PAGES_PER_FOLDER;
// Folder levels under the source root that make a branch: folders are taken in turn from each branch.
const BRANCH_DEPTH = 3;

// 150 questions (docs/superpowers/specs/2027-01-02-evaluation-design.md).
export const QUESTION_PLAN: Record<EvalCategory, number> = {
  FACT: 30,
  VAGUE: 20,
  SYNTHESIS: 15,
  TIMELINE: 15,
  IMAGES: 10,
  NO_ANSWER: 10,
  CONVERSATION: 50,
};
export const HOLDOUT_SIZE = 40;

/** Same seed, same draw. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

export type CorpusCandidate = { id: string; sourcePath: string | null };
export type CorpusFolder = { path: string; documentIds: string[] };

/**
 * The folders and pages of the corpus: folders shuffled then taken in turn from each branch of the tree, so that no
 * series fills it; `perFolder` pages each at random, more folders while under `size` pages.
 */
export function sampleCorpus(
  candidates: readonly CorpusCandidate[],
  random: () => number,
  { size = CORPUS_SIZE, perFolder = PAGES_PER_FOLDER } = {},
): CorpusFolder[] {
  const byFolder = new Map<string, string[]>();
  for (const { id, sourcePath } of candidates) {
    const folder = sourcePath ?? "";
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), id]);
  }

  const byBranch = new Map<string, string[]>();
  for (const folder of shuffle([...byFolder.keys()].sort(), random)) {
    const branch = folder.split("/").slice(0, BRANCH_DEPTH + 1).join("/");
    byBranch.set(branch, [...(byBranch.get(branch) ?? []), folder]);
  }

  const queues = shuffle([...byBranch.values()], random);
  const folders: CorpusFolder[] = [];
  let pages = 0;

  while (pages < size && queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      const folder = queue.shift();
      if (folder === undefined) continue;
      const documentIds = shuffle(byFolder.get(folder)!, random).slice(0, Math.min(perFolder, size - pages));
      folders.push({ path: folder, documentIds });
      pages += documentIds.length;
      if (pages >= size) break;
    }
  }

  return folders;
}

/** The category of each question to write, in a random order, so that folders and categories mix. */
export function planCategories(random: () => number, plan: Record<EvalCategory, number> = QUESTION_PLAN): EvalCategory[] {
  return shuffle(
    (Object.entries(plan) as [EvalCategory, number][]).flatMap(([category, count]) => Array<EvalCategory>(count).fill(category)),
    random,
  );
}

/** The positions kept for control: a share of each category, so that the control set looks like the rest. */
export function pickHoldout(categories: readonly EvalCategory[], random: () => number, size = HOLDOUT_SIZE): Set<number> {
  const share = size / Math.max(categories.length, 1);
  const byCategory = new Map<EvalCategory, number[]>();
  categories.forEach((category, position) => byCategory.set(category, [...(byCategory.get(category) ?? []), position]));

  const holdout = new Set<number>();
  for (const positions of byCategory.values()) {
    for (const position of shuffle(positions, random).slice(0, Math.round(positions.length * share))) holdout.add(position);
  }
  return holdout;
}
