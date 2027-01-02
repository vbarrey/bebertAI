import { ANSWER_STYLE, BLOCK_INSTRUCTIONS } from "@/lib/ai/agent/prompt";
import type { AIProviderClient } from "@/lib/ai/provider";
import type { PipelineParameters } from "@/lib/pipeline/parameters";

import { questionScore, type RunResult } from "./compare";
import { JUDGE_MODEL } from "./generate";
import type { RunSummary } from "./measures";
import { applyOverrides } from "./overrides";
import { CATEGORY_LABELS, JUDGE_CRITERIA } from "./types";

// Worst work questions shown to the model: enough to see patterns, not so many that one case drowns them.
const WORST = 15;
const ANSWER_CHARS = 1500;

export type Proposal = { name: string; rationale: string; expectedEffect: string; overrides: string };
export type Proposals = { diagnosis: string; proposals: Proposal[]; codeIdeas: string[]; rejected: string[] };

// What a variant may change, in words: the rest of the pipeline is fixed by the index.
const TUNABLE = `Paramètres qu'une variante peut changer (JSON partiel du pipeline, fusionné sur l'actuel) :
- retrieval.topK : nombre d'extraits de la recherche initiale (entier, typiquement 3 à 12).
- retrieval.scoreThreshold : similarité minimale de la recherche sémantique (0 à 1).
- retrieval.neighborChunks : morceaux voisins ajoutés avant et après chaque résultat (0 à 5).
- retrieval.hybrid.sparseWeight : poids de la recherche lexicale (BM25) face à la sémantique qui pèse 1.
- retrieval.hybrid.denseLimit / sparseLimit : candidats de chaque recherche avant fusion.
- retrieval.rerank.candidates : candidats passés au reranker avant d'en garder topK (max 100).
- agent.maxToolRounds : tours d'outils de l'agent (1 à 10 ; à partir du 5e, l'utilisateur voit une « recherche approfondie »).
- generation.maxTokens : longueur maximale de la réponse, réflexion comprise.
- generation.systemPrompt : le prompt système ; il REMPLACE le prompt actuel, donne donc le texte complet.
Interdit : extraction, chunking, embedding, import (ils exigent une réindexation).
Sans effet : generation.temperature (les modèles Claude actuels la refusent, elle n'est pas envoyée) ; ne la propose pas.`;

const OUTPUT_FORMAT = {
  type: "object",
  properties: {
    diagnosis: { type: "string" },
    proposals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: { name: { type: "string" }, rationale: { type: "string" }, expectedEffect: { type: "string" }, overrides: { type: "string" } },
        required: ["name", "rationale", "expectedEffect", "overrides"],
      },
    },
    codeIdeas: { type: "array", items: { type: "string" } },
  },
  required: ["diagnosis", "proposals", "codeIdeas"],
};

/** What the model reads: the run's figures, the pipeline, the instructions in code, and the worst work answers. */
export function proposalPrompt(summary: RunSummary, parameters: PipelineParameters, results: readonly RunResult[]): string {
  const worst = results
    .filter((result) => !result.holdout && result.turns)
    .map((result) => ({ result, score: questionScore(result.turns) ?? 0 }))
    .sort((a, b) => a.score - b.score)
    .slice(0, WORST);

  const cases = worst.map(({ result, score }) => `<question categorie="${CATEGORY_LABELS[result.category]}" score="${score}">
${result.turns!.map((turn, index) => `Tour ${index + 1} : ${turn.turn.question}
Réponse attendue : ${turn.turn.reference}
Réponse donnée : ${turn.answer.slice(0, ANSWER_CHARS)}${turn.answer.length > ANSWER_CHARS ? "…" : ""}
Appels d'outils : ${turn.tools.map((call) => `${call.name} ${JSON.stringify(call.input)}`).join(" ; ") || "aucun"}
Pages attendues trouvées par la recherche initiale : ${turn.measures.retrieval ? `${turn.measures.retrieval.found}/${turn.measures.retrieval.expected}` : "sans objet"}
Juge : ${JUDGE_CRITERIA.map((criterion) => `${criterion} ${turn.judge?.[criterion].score ?? "?"}/5 (${turn.judge?.[criterion].reason ?? ""})`).join(" ; ")}`).join("\n\n")}
</question>`).join("\n\n");

  const { retrieval, agent, generation } = parameters;
  return `Tu améliores BebertAI, un assistant de recherche documentaire (RAG avec agent) sur des archives de la Seconde Guerre mondiale. Une évaluation vient de noter ses réponses ; propose des variantes de configuration à tester.

Résultats de l'évaluation (notes du juge de 1 à 5, parts de 0 à 1) :
${JSON.stringify(summary)}

Configuration actuelle :
${JSON.stringify({ retrieval: { ...retrieval, hybrid: { ...retrieval.hybrid, translation: undefined }, rerank: { ...retrieval.rerank, providerId: undefined } }, agent, generation: { modelName: generation.modelName, maxTokens: generation.maxTokens, systemPrompt: generation.systemPrompt } })}

Consignes écrites dans le code, ajoutées après le prompt système (une variante ne peut pas les changer ; une idée à leur sujet va dans codeIdeas) :
${ANSWER_STYLE}
${BLOCK_INSTRUCTIONS.split("\n").slice(0, 8).join("\n")}

${TUNABLE}

Les ${worst.length} moins bonnes questions de travail :
${cases}

Rends :
- diagnosis : en français, 3 à 6 phrases, les causes récurrentes des mauvaises notes, en distinguant ce qui vient de la recherche, des outils, de la mise en page et de la rédaction.
- proposals : 1 à 3 variantes, chacune ciblant une cause, la plus petite modification qui peut la corriger : name (court), rationale (pourquoi, d'après les cas), expectedEffect (ce qui devrait bouger), overrides (le JSON partiel, en texte). Ne propose pas ce qui est déjà la configuration.
- codeIdeas : 0 à 3 idées de changement dans le code (consignes, outils), en une phrase chacune.`;
}

/** Claude Opus's proposals from a run; those whose JSON is not a valid variant are named in `rejected`. */
export async function proposeImprovements(client: AIProviderClient, summary: RunSummary, parameters: PipelineParameters, results: readonly RunResult[]): Promise<Proposals> {
  let text = "";
  for await (const chunk of client.chat({
    modelName: JUDGE_MODEL,
    think: true,
    maxTokens: 24_000,
    format: OUTPUT_FORMAT,
    messages: [{ role: "user", content: proposalPrompt(summary, parameters, results) }],
  })) text += chunk.content;

  const written = JSON.parse(text) as Omit<Proposals, "rejected">;
  const valid = written.proposals.filter((proposal) => !("error" in applyOverrides(parameters, proposal.overrides)));
  return {
    diagnosis: written.diagnosis,
    proposals: valid.map((proposal) => ({ ...proposal, overrides: JSON.stringify(JSON.parse(proposal.overrides), null, 2) })),
    codeIdeas: written.codeIdeas,
    rejected: written.proposals.filter((proposal) => !valid.includes(proposal)).map((proposal) => proposal.name),
  };
}
