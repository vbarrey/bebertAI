import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { toTurns } from "./generate";

const pages = [{ id: "a", name: "p1", text: "" }, { id: "b", name: "p2", text: "" }];
const turn = (pagesCited: number[], block = "aucun") => ({ question: "Q ?", reference: "R.", pages: pagesCited, tools: [], block });

describe("toTurns", () => {
  it("maps page numbers to document ids and 'aucun' to no block", () => {
    assert.deepEqual(toTurns({ usable: true, turns: [turn([2, 2, 1], "timeline")] }, "TIMELINE", pages), [
      { question: "Q ?", reference: "R.", documentIds: ["b", "a"], tools: [], block: "timeline" },
    ]);
  });

  it("refuses unusable pages, a wrong number of turns and questions pointing at no given page", () => {
    assert.equal(toTurns({ usable: false, turns: [] }, "FACT", pages), null);
    assert.equal(toTurns({ usable: true, turns: [turn([1]), turn([1])] }, "FACT", pages), null);
    assert.equal(toTurns({ usable: true, turns: [turn([1])] }, "CONVERSATION", pages), null);
    assert.equal(toTurns({ usable: true, turns: [turn([7])] }, "FACT", pages), null);
  });

  it("keeps a question the corpus does not answer without pages", () => {
    assert.deepEqual(toTurns({ usable: true, turns: [turn([])] }, "NO_ANSWER", [])?.[0]?.documentIds, []);
  });
});
