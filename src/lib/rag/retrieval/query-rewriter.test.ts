import assert from "node:assert/strict";
import { it } from "node:test";

import type { AIProviderClient } from "@/lib/ai/provider";
import type { Message } from "@/lib/ai/types";

import { rewriterInput, standaloneQuery } from "./query-rewriter";

const conversation: Message[] = [
  { role: "user", content: "Dis m'en plus sur l'organigramme secret de novembre 1944" },
  { role: "assistant", content: "L'organigramme de la Hauptgruppe I Panzerfertigung…\n```bebert-block\n{\"type\":\"gallery\"}\n```" },
  { role: "user", content: "quel est le rapport avec les chars ?" },
];

function provider(answer: string | Error): AIProviderClient {
  return {
    async *chat() {
      if (answer instanceof Error) throw answer;
      yield { content: answer };
    },
  } as unknown as AIProviderClient;
}

it("leaves a first question alone", async () => {
  assert.equal(rewriterInput(conversation.slice(-1)), null);
  assert.equal(await standaloneQuery(provider(new Error("never called")), "m", conversation.slice(-1)), "quel est le rapport avec les chars ?");
});

it("gives the rewriter the earlier turns without their blocks", () => {
  const input = rewriterInput(conversation)!;
  assert.match(input, /Hauptgruppe I Panzerfertigung/);
  assert.doesNotMatch(input, /bebert-block/);
  assert.match(input, /Dernière question : quel est le rapport avec les chars \?$/);
});

it("searches the rewritten query, or the question when the model fails", async () => {
  const rewritten = "« lien entre l'organigramme de la Hauptgruppe I Panzerfertigung et la production de chars »\n";
  assert.equal(await standaloneQuery(provider(rewritten), "m", conversation), "lien entre l'organigramme de la Hauptgruppe I Panzerfertigung et la production de chars");
  assert.equal(await standaloneQuery(provider(new Error("down")), "m", conversation), "quel est le rapport avec les chars ?");
});
