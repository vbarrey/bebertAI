import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as generate from "./generate";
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

describe("readable and folderPrompt", () => {
  it("leaves out empty pages and transcriptions looping over the same lines", () => {
    const { readable } = generate;
    assert.equal(readable("B"), false);
    assert.equal(readable(Array(40).fill("Heeresversuchsstelle für Panzer und Motorisierung").join("\n")), false);
    assert.equal(readable("Der Kommandeur meldet am 12. Mai 1944 die Ankunft der Abteilung in Kummersdorf nach dreitägigem Marsch."), true);
  });

  it("hides the file names and lists the questions already written on the folder", () => {
    const prompt = generate.folderPrompt("FACT", { path: "Root/RH 8/2660 Boîte", pages: [{ id: "a", name: "RH_8_2660_0001.jpg", text: "Texte" }] }, ["Quelle date ?"]);
    assert.ok(!prompt.includes("RH_8_2660_0001.jpg"));
    assert.ok(prompt.includes("- Quelle date ?"));
  });
});
