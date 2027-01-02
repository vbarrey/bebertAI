import { AIProviderType, EvalSetStatus, type EvalCategory, type Prisma } from "@prisma/client";

import { BLOCK_TYPES } from "@/lib/ai/blocks";
import type { AIProviderClient } from "@/lib/ai/provider";
import { userErrorMessage } from "@/lib/ai/chat/error-message";
import { mapWithConcurrency } from "@/lib/concurrency";
import { getPipelineProvider } from "@/lib/pipeline/config";
import { prisma } from "@/lib/prisma";

import { pickHoldout, planCategories, seededRandom, shuffle } from "./corpus";
import { EVAL_TOOLS, EvalTurnsSchema, type EvalTurn } from "./types";

// Writes the questions, and judges the answers (PR 2).
export const JUDGE_MODEL = "claude-opus-5-5";
// Calls at once.
const CONCURRENCY = 4;
// Folders tried for one question before giving it up.
const ATTEMPTS = 3;
// Text of a page given to the model: an archive scan read by the vision model is rarely longer.
const PAGE_CHARS = 5000;
const NO_BLOCK = "aucun";
// A page under this many letters has nothing to ask about.
const MIN_PAGE_LETTERS = 80;
// Share of distinct lines under which a transcription is a loop (the vision model repeating itself).
const MIN_DISTINCT_LINES = 0.4;
// One per question the corpus does not answer, so that they do not all fall on the same subject.
const NO_ANSWER_THEMES = [
  "le front de l'Est", "la guerre du Pacifique", "la Résistance française", "la Shoah et les camps", "la marine alliée",
  "l'aviation alliée", "l'Afrique du Nord", "la campagne d'Italie", "la vie civile en Grande-Bretagne", "l'économie de guerre américaine",
];

/** The instance's Anthropic provider offering Claude Opus 5.5; throws in words for the admin without one. */
export async function getJudgeClient(): Promise<AIProviderClient> {
  const model = await prisma.aIModel.findFirst({
    where: { name: JUDGE_MODEL, enabled: true, provider: { type: AIProviderType.ANTHROPIC, enabled: true } },
    select: { providerId: true },
  });
  if (!model) {
    throw new Error(`Aucun fournisseur Anthropic actif ne propose ${JUDGE_MODEL} : ajoutez-le ou synchronisez ses modèles (Administration > Fournisseurs et modèles).`);
  }
  return getPipelineProvider({ providerId: model.providerId, modelName: JUDGE_MODEL }, "évaluation");
}

const CONTEXT = `Tu prépares le jeu d'évaluation de BebertAI, un assistant de recherche documentaire sur des archives de la Seconde Guerre mondiale : surtout des scans d'archives allemandes, transcrits par un modèle de vision (la transcription peut contenir des erreurs). L'utilisateur est un chercheur francophone qui pose ses questions en français, sans voir les pages.`;

const FIELDS = `Champs de chaque tour :
- question : en français (aucun mot allemand sauf un nom propre ou un terme sans équivalent), comme l'écrirait l'utilisateur ; sans numéro de page ni cote d'archive. La première question se comprend seule : pas de « ce », « cette », « ces » sans référent.
- reference : la réponse attendue, en français, en 1 à 4 phrases complètes, avec les faits exacts des pages, sans connaissance extérieure ni remarque sur la transcription, le titre du dossier ou la qualité des données.
Tout ce que disent question et référence doit venir du texte des pages : ni le chemin du dossier, ni un nom de personne, de document ou d'auteur absent du texte.
- pages : les numéros des pages qui portent la réponse.
- tools : les outils qu'une bonne réponse doit appeler, parmi search (chercher d'autres passages), search_image (chercher des images à montrer), list_documents (lister des documents par nom, date ou format), read_document (lire un document en entier). Vide quand la recherche faite avant la réponse suffit : le cas général d'une question ciblée.
- block : le bloc d'affichage qu'une bonne réponse montre (timeline : frise de 3 dates ou plus ; page_zoom : un passage précis du scan ; gallery : des images ou pages demandées ; comparison, people, chart, quote…), ou "${NO_BLOCK}" s'il n'en faut pas.`;

const CATEGORY_RULES: Record<Exclude<EvalCategory, "NO_ANSWER">, string> = {
  FACT: "Une question précise sur un fait d'une page : date, nom, grade, unité, lieu, chiffre. block : le plus souvent aucun ; page_zoom seulement si la réponse tient dans un détail à voir sur le scan (signature, tampon, case d'un tableau). Un seul tour.",
  VAGUE: "Une question courte (moins de 12 mots), en mots courants : sans les termes exacts, noms propres, chiffres ni dates des pages, comme la taperait quelqu'un qui ne connaît pas le document. Un seul tour.",
  SYNTHESIS: "Une question qui demande de rassembler ou résumer ce que disent au moins 2 des pages (pages : toutes celles utilisées). Un seul tour.",
  TIMELINE: "Une question qui demande le déroulé ou la chronologie d'événements datés dans les pages, au moins 3 événements réels qui se suivent et forment une même histoire (pas une date de rédaction, une cote ou une liste de dates sans lien) ; block : timeline. Sinon : usable false. Un seul tour.",
  IMAGES: "Une demande à voir des pages ou des documents sur le sujet des pages (« montre-moi… ») ; tools : search_image ; block : gallery ; reference : ce que montrent les pages attendues. Un seul tour.",
  CONVERSATION: "Une conversation de 2 ou 3 tours : une première question, puis une ou deux relances qui ne se comprennent qu'avec ce qui précède (« et lui ? », « pourquoi ? », « à quelle date ? », « montre-moi la page »). Chaque tour a sa référence, ses pages, ses outils et son bloc.",
};

const OUTPUT_FORMAT = {
  type: "object",
  properties: {
    usable: { type: "boolean" },
    turns: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          question: { type: "string" },
          reference: { type: "string" },
          pages: { type: "array", items: { type: "integer" } },
          tools: { type: "array", items: { type: "string", enum: [...EVAL_TOOLS] } },
          block: { type: "string", enum: [...BLOCK_TYPES, NO_BLOCK] },
        },
        required: ["question", "reference", "pages", "tools", "block"],
      },
    },
  },
  required: ["usable", "turns"],
};

type Page = { id: string; name: string; text: string };
export type Folder = { path: string; pages: Page[] };
type Written = { usable: boolean; turns: { question: string; reference: string; pages: number[]; tools: string[]; block: string }[] };

/**
 * `written`: the questions already written on this folder (it is used again once every folder was): the model writes
 * another one.
 */
export function folderPrompt(category: Exclude<EvalCategory, "NO_ANSWER">, folder: Folder, written: readonly string[] = []): string {
  const pages = folder.pages
    .map((page, index) => `<page numero="${index + 1}">\n${page.text.slice(0, PAGE_CHARS)}\n</page>`)
    .join("\n");
  const others = written.length
    ? `\nQuestions déjà écrites sur ce dossier, à ne pas refaire ni reformuler : porte sur un autre fait ou un autre aspect.\n${written.map((question) => `- ${question}`).join("\n")}\n`
    : "";
  return `${CONTEXT}

Voici les pages d'un dossier d'archive (rangé sous « ${folder.path.split("/").slice(-2).join(" / ")} » : ce chemin sert à situer, pas à écrire la question). Écris une question de la catégorie suivante, à laquelle ces pages répondent.
${CATEGORY_RULES[category]}
${FIELDS}
Pages vides, illisibles ou trop pauvres pour cette catégorie : usable false et turns vide.
${others}
${pages}`;
}

export function noAnswerPrompt(folders: readonly Folder[], theme: string): string {
  return `${CONTEXT}

Voici les dossiers du corpus évalué :
${folders.map((folder) => `- ${folder.path.split("/").slice(-2).join(" / ")}`).join("\n")}

Écris une question de chercheur sur la Seconde Guerre mondiale, dans le thème « ${theme} », à laquelle ce corpus ne répond certainement pas : un sujet absent de tous ces dossiers, pas une variante de l'un d'eux. Un seul tour, usable true.
${FIELDS}
Ici : reference « Les documents ne contiennent rien sur ce sujet. », pages vide, tools vide, block "${NO_BLOCK}".`;
}

/** The turns of the model's answer, the page numbers as the documents' ids; null when unusable for the category. */
export function toTurns(written: Written, category: EvalCategory, pages: readonly Page[]): EvalTurn[] | null {
  if (!written.usable) return null;
  const count = written.turns.length;
  if (category === "CONVERSATION" ? count < 2 || count > 3 : count !== 1) return null;

  const turns = EvalTurnsSchema.safeParse(written.turns.map((turn) => ({
    question: turn.question,
    reference: turn.reference,
    documentIds: [...new Set(turn.pages.flatMap((number) => pages[number - 1]?.id ?? []))],
    tools: turn.tools,
    block: turn.block === NO_BLOCK ? null : turn.block,
  })));
  if (!turns.success) return null;
  // A question on the pages must point at one of them.
  if (category !== "NO_ANSWER" && turns.data.some((turn) => turn.documentIds.length === 0)) return null;
  return turns.data;
}

async function write(client: AIProviderClient, prompt: string): Promise<Written> {
  const once = async () => {
    let text = "";
    for await (const chunk of client.chat({
      modelName: JUDGE_MODEL,
      think: true,
      maxTokens: 16_000,
      format: OUTPUT_FORMAT,
      messages: [{ role: "user", content: prompt }],
    })) text += chunk.content;
    return JSON.parse(text) as Written;
  };
  // One more try: a network error or a cut answer should not lose the question.
  return once().catch(once);
}

/** A page worth a question: enough letters, and not a transcription looping over the same lines. */
export function readable(text: string): boolean {
  if ((text.match(/\p{L}/gu)?.length ?? 0) < MIN_PAGE_LETTERS) return false;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.length < 10 || new Set(lines).size / lines.length >= MIN_DISTINCT_LINES;
}

/** The corpus of a set by folder: the project's selected documents with their text, the unreadable pages left out. */
async function corpusFolders(projectId: string): Promise<Folder[]> {
  const documents = await prisma.document.findMany({
    where: { projects: { some: { projectId } } },
    select: { id: true, displayName: true, sourcePath: true, chunks: { orderBy: { position: "asc" }, select: { text: true } } },
    orderBy: { displayName: "asc" },
  });
  const byPath = new Map<string, Page[]>();
  for (const document of documents) {
    const path = document.sourcePath ?? "";
    const page = { id: document.id, name: document.displayName, text: document.chunks.map((chunk) => chunk.text).join("\n") };
    if (readable(page.text)) byPath.set(path, [...(byPath.get(path) ?? []), page]);
  }
  return [...byPath].map(([path, pages]) => ({ path, pages }));
}

/**
 * Writes the questions of a set: each category of the plan on the next folder (in a random order, folders reused
 * once all are used), up to ATTEMPTS folders when the model finds one unusable. A question given up is left out.
 */
export async function runEvalSetGeneration(setId: string): Promise<void> {
  const set = await prisma.evalSet.findUnique({ where: { id: setId } });
  if (!set || set.status !== EvalSetStatus.GENERATING) return;

  try {
    // A job run again after the worker stopped mid-way (BullMQ stalled job) starts over.
    await prisma.evalQuestion.deleteMany({ where: { setId } });
    await prisma.evalSet.update({ where: { id: setId }, data: { progress: 0 } });
    const client = await getJudgeClient();
    const random = seededRandom([...setId].reduce((hash, char) => Math.imul(hash, 31) + char.charCodeAt(0), 0));
    const folders = shuffle(await corpusFolders(set.projectId), random);
    if (folders.length === 0) throw new Error("Le corpus est vide : le projet de l'évaluation n'a plus de documents.");

    const categories = planCategories(random);
    const holdout = pickHoldout(categories, random);
    let next = 0;
    let written = 0;
    let themes = 0;
    const questionsOf = new Map<string, string[]>();

    await mapWithConcurrency(categories, CONCURRENCY, async (category, position) => {
      let turns: EvalTurn[] | null = null;

      if (category === "NO_ANSWER") {
        turns = toTurns(await write(client, noAnswerPrompt(folders, NO_ANSWER_THEMES[themes++ % NO_ANSWER_THEMES.length]!)), category, []);
      } else {
        for (let attempt = 0; attempt < ATTEMPTS && !turns; attempt++) {
          const folder = folders[next++ % folders.length]!;
          turns = toTurns(await write(client, folderPrompt(category, folder, questionsOf.get(folder.path))), category, folder.pages);
          if (turns) questionsOf.set(folder.path, [...(questionsOf.get(folder.path) ?? []), ...turns.map((turn) => turn.question)]);
        }
      }

      if (turns) {
        await prisma.evalQuestion.create({
          data: { setId, position, category, turns: turns as Prisma.InputJsonValue, holdout: holdout.has(position) },
        });
        written++;
      }
      await prisma.evalSet.update({ where: { id: setId }, data: { progress: { increment: 1 } } });
    });

    await prisma.evalSet.update({
      where: { id: setId },
      data: {
        status: EvalSetStatus.READY,
        finishedAt: new Date(),
        errorMessage: written < categories.length ? `${categories.length - written} question(s) abandonnée(s) : pages inexploitables.` : null,
      },
    });
  } catch (error) {
    console.error(`Evaluation set ${setId} failed:`, error);
    await prisma.evalSet.update({
      where: { id: setId },
      data: { status: EvalSetStatus.FAILED, finishedAt: new Date(), errorMessage: userErrorMessage(error, true) },
    });
  }
}
