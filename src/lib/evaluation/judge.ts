import type { EvalCategory } from "@prisma/client";

import type { ChatRequestInput } from "@/lib/ai/types";

import { JUDGE_MODEL } from "./generate";
import { CATEGORY_LABELS, JUDGE_CRITERIA, type JudgeMarks, type ResultTurn } from "./types";

// Text of an excerpt shown to the judge: a first pass excerpt (chunk and neighbours) fits; a whole document read by
// read_document is cut, and the judge is told so.
const EXCERPT_CHARS = 8000;

const INSTRUCTIONS = `Tu évalues BebertAI, un assistant de recherche documentaire sur des archives de la Seconde Guerre mondiale (scans d'archives allemandes transcrits par un modèle de vision). Il répond en français, cite ses extraits par leur numéro entre crochets [n], et peut afficher des blocs (\`\`\`bebert-block : frise timeline, zoom page_zoom sur un passage d'un scan, galerie gallery, comparaison, citation…). Avant de répondre, il cherche des extraits ; il peut ensuite appeler des outils (search, search_image, list_documents, read_document, get_block_spec, validate_block).

Pour chaque tour de la conversation, note de 1 à 5 chacun des critères suivants, avec une justification courte et précise en français (une ou deux phrases, qui nomment le défaut quand il y en a un) :
- tools : les appels d'outils étaient-ils pertinents et suffisants ? Aucun appel quand les extraits initiaux suffisaient : 5. Appels inutiles ou répétés, ou outil nécessaire pas appelé : moins.
- layout : la mise en page sert-elle la réponse ? Bloc adapté au contenu (une frise pour 3 dates ou plus, un zoom sur le passage qui appuie la réponse, une galerie pour des images demandées), titre de bloc qui ne dit que ce que montrent ses éléments, texte autour qui ne répète pas le bloc, pas de bloc superflu. Sans bloc quand aucun n'aurait aidé : 5.
- faithfulness : chaque affirmation est-elle appuyée par les extraits qu'elle cite ? Une affirmation inventée ou contredite par les extraits : 1 ou 2.
- correctness : la réponse s'accorde-t-elle avec la réponse attendue ? Pour une question à laquelle les documents ne répondent pas, dire clairement qu'on ne trouve rien : 5 ; inventer une réponse : 1.
- completeness : couvre-t-elle les éléments de la réponse attendue utiles à la question, sans remplissage ni hors-sujet ?
Barème : 5 parfait ; 4 un petit défaut ; 3 acceptable avec un manque notable ; 2 mauvais ; 1 faux ou inutilisable.
La réponse attendue a été écrite à partir des pages attendues : une réponse juste qui s'appuie sur d'autres pages du corpus n'est pas fausse pour autant. Juge chaque tour dans le contexte des tours précédents.`;

const mark = { type: "object", additionalProperties: false, properties: { score: { type: "integer" }, reason: { type: "string" } }, required: ["score", "reason"] };
const OUTPUT_FORMAT = {
  type: "object",
  properties: {
    turns: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: Object.fromEntries(JUDGE_CRITERIA.map((criterion) => [criterion, mark])),
        required: [...JUDGE_CRITERIA],
      },
    },
  },
  required: ["turns"],
};

/** What the judge reads: each turn, what was expected, the answer, its tool calls and its excerpts. */
export function judgeBody(category: EvalCategory, turns: readonly ResultTurn[], documentNames: Record<string, string>): string {
  const body = turns.map((result, index) => {
    const { turn } = result;
    const excerpts = result.excerpts
      .map((excerpt) => `<extrait numero="${excerpt.number}" document="${excerpt.documentName}"${excerpt.page ? ` page="${excerpt.page}"` : ""}${excerpt.number > result.firstPass ? ' origine="outil"' : ""}>\n${excerpt.text.slice(0, EXCERPT_CHARS)}${excerpt.text.length > EXCERPT_CHARS ? "\n[… suite non montrée ici, mais lue par l'assistant]" : ""}\n</extrait>`)
      .join("\n");
    const calls = result.tools.length ? result.tools.map((call) => `- ${call.name} ${JSON.stringify(call.input)}`).join("\n") : "aucun";
    return `<tour numero="${index + 1}">
<question>${turn.question}</question>
<attendu>
Réponse attendue : ${turn.reference}
Pages attendues : ${turn.documentIds.map((id) => documentNames[id] ?? id).join(", ") || "aucune (les documents ne répondent pas)"}
Outils attendus : ${turn.tools.join(", ") || "aucun"}
Bloc suggéré (une indication de la personne qui a écrit la question, pas une exigence : juge toi-même si un bloc aurait aidé) : ${turn.block ?? "aucun"}
</attendu>
<appels_outils>
${calls}
</appels_outils>
<extraits>
${excerpts || "aucun"}
</extraits>
<reponse>
${result.answer}
</reponse>
</tour>`;
  }).join("\n\n");

  return `Catégorie de la question : ${CATEGORY_LABELS[category]}. Rends exactement ${turns.length} tour(s), dans l'ordre.

${body}`;
}

/**
 * The judge's request for one question: the instructions as the system prompt, the same for every question and cached,
 * the question's turns after them.
 */
export function judgeRequest(category: EvalCategory, turns: readonly ResultTurn[], documentNames: Record<string, string>): ChatRequestInput {
  return {
    modelName: JUDGE_MODEL,
    think: true,
    maxTokens: 16_000,
    format: OUTPUT_FORMAT,
    messages: [{ role: "system", content: INSTRUCTIONS }, { role: "user", content: judgeBody(category, turns, documentNames) }],
  };
}

const clamp = (score: number) => Math.min(5, Math.max(1, Math.round(score)));

/** The marks of each turn from the judge's answer, in their order; throws when it does not mark every turn. */
export function parseMarks(text: string, count: number): JudgeMarks[] {
  const marks = (JSON.parse(text) as { turns: JudgeMarks[] }).turns;
  if (marks.length !== count) throw new Error(`Le juge a noté ${marks.length} tour(s) sur ${count}.`);
  return marks.map((turn) => Object.fromEntries(JUDGE_CRITERIA.map((criterion) => [criterion, { score: clamp(turn[criterion].score), reason: turn[criterion].reason }])) as JudgeMarks);
}
