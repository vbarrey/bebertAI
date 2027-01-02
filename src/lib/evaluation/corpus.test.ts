import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { pickHoldout, planCategories, QUESTION_PLAN, sampleCorpus, seededRandom } from "./corpus";

const candidates = (branches: number, foldersPerBranch: number, pages: number) =>
  Array.from({ length: branches }, (_, b) => Array.from({ length: foldersPerBranch }, (_, f) =>
    Array.from({ length: pages }, (_, p) => ({ id: `b${b}-f${f}-p${p}`, sourcePath: `Root/Branch ${b}/Series/Sub/Folder ${f}` })),
  )).flat(2);

describe("sampleCorpus", () => {
  it("takes 3 pages from each of 100 folders, spread over the branches", () => {
    const folders = sampleCorpus(candidates(5, 40, 6), seededRandom(1));

    assert.equal(folders.length, 100);
    assert.ok(folders.every((folder) => folder.documentIds.length === 3));
    const perBranch = Object.values(Object.groupBy(folders, (folder) => folder.path.split("/")[1]!)).map((group) => group!.length);
    assert.deepEqual(perBranch, [20, 20, 20, 20, 20]);
  });

  it("fills up with more folders when folders are small", () => {
    const folders = sampleCorpus(candidates(2, 200, 1), seededRandom(1));

    assert.equal(folders.reduce((total, folder) => total + folder.documentIds.length, 0), 300);
  });

  it("gives what there is under 300 pages, each once", () => {
    const folders = sampleCorpus(candidates(1, 10, 2), seededRandom(1));
    const ids = folders.flatMap((folder) => folder.documentIds);

    assert.equal(ids.length, 20);
    assert.equal(new Set(ids).size, 20);
  });

  it("draws the same corpus from the same seed", () => {
    assert.deepEqual(sampleCorpus(candidates(3, 50, 4), seededRandom(7)), sampleCorpus(candidates(3, 50, 4), seededRandom(7)));
  });
});

describe("planCategories and pickHoldout", () => {
  it("plans 150 questions and keeps 40 for control, in every category", () => {
    const categories = planCategories(seededRandom(1));
    const holdout = pickHoldout(categories, seededRandom(2));

    assert.equal(categories.length, 150);
    assert.equal(categories.filter((category) => category === "CONVERSATION").length, QUESTION_PLAN.CONVERSATION);
    assert.equal(holdout.size, 40);
    assert.equal(new Set([...holdout].map((position) => categories[position])).size, 7);
  });
});
