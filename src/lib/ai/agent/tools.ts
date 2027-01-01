import type { Prisma } from "@prisma/client";
import { z } from "zod";

import type { ToolCall, ToolDefinition, ToolResult } from "@/lib/ai/tools";
import type { ChatSource } from "@/lib/ai/types";
import type { PipelineParameters } from "@/lib/pipeline/parameters";
import { prisma } from "@/lib/prisma";
import { joinChunks, type Excerpt } from "@/lib/rag/context";
import { documentFilter, documentScopeWhere, getConversationScope } from "@/lib/rag/retrieval/document-scope";
import { searchDocuments, type PipelineModel } from "@/lib/rag/retrieval/search";
import { formatDocumentList, formatExcerpts } from "./prompt";
import { viewAttachment } from "@/lib/attachments/attachments";
import { BLOCK_LANGUAGE, BLOCK_TYPES, blockSpec, parseBlock } from "@/lib/ai/blocks";

// About 6 000 tokens of French text: what read_document returns at most.
export const TOOL_RESULT_MAX_CHARS = 24_000;
const PREVIEW_LENGTH = 300;
const MAX_LISTED = 50;
const MAX_QUERY_LENGTH = 500;
const MAX_IMAGES = 12;
// The image formats of Document.format (lib/documents/format.ts).
const IMAGE_FORMATS = ["PNG", "JPEG"];

/** Set by the server from the conversation, never from the model's input. */
export type AgentContext = {
  conversationId: string;
  // The owner of the conversation, checked by the chat route: their collection.
  userId: string;
  parameters: PipelineParameters;
  // The conversation's small model; the pipeline's when unset.
  translationModel?: PipelineModel;
  // What the conversation's model reads (VISION, DOCUMENTS), for view_file.
  accepts?: { images: boolean; documents: boolean };
};

export type SearchDocuments = typeof searchDocuments;

function excerptPreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH).trimEnd()}…` : flat;
}

/**
 * The excerpts given to the model over the whole answer (first pass, then tools), numbered once: the "[n]" of the
 * answer stay valid for the sources shown.
 */
export class SourceRegistry {
  readonly excerpts: Excerpt[] = [];

  /** Their 1-based numbers; an excerpt already given keeps its own. */
  add(excerpts: Excerpt[]): { number: number; excerpt: Excerpt }[] {
    return excerpts.map((excerpt) => {
      const known = this.excerpts.findIndex((other) => other.documentId === excerpt.documentId && other.text === excerpt.text);
      if (known >= 0) return { number: known + 1, excerpt };

      this.excerpts.push(excerpt);
      return { number: this.excerpts.length, excerpt };
    });
  }

  get(number: number): Excerpt | undefined {
    return this.excerpts[number - 1];
  }

  sources(): ChatSource[] {
    return this.excerpts.map(({ documentId, documentName, chunkId, chunkPage, text }) => ({
      documentId,
      documentName,
      chunkId,
      pageNumber: chunkPage,
      preview: excerptPreview(text),
    }));
  }
}

// Not z.iso.date(): its long pattern would go to the model with every question.
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => !Number.isNaN(Date.parse(value)), "Date invalide");
const filters = {
  projet: z.string().min(1).optional().describe("Nom d'un projet : ses documents seulement."),
  depuis: date.optional().describe("Documents importés à partir de cette date (AAAA-MM-JJ)."),
  jusqua: date.optional().describe("Documents importés jusqu'à cette date incluse (AAAA-MM-JJ)."),
  types: z.array(z.string().min(1)).optional().describe("Formats acceptés, par exemple PDF, DOCX, TXT."),
};

const inputs = {
  search: z.object({
    requete: z.string().min(1).max(MAX_QUERY_LENGTH).describe("Ce qu'il faut chercher, en langage courant."),
    ...filters,
  }),
  list_documents: z.object({
    nom: z.string().min(1).optional().describe("Partie du nom du document."),
    ...filters,
    tri: z.enum(["recent", "ancien", "nom"]).default("recent"),
    limite: z.number().int().min(1).max(MAX_LISTED).default(20),
  }),
  read_document: z.object({
    id: z.string().min(1).describe("Identifiant du document, donné par les autres outils."),
    page: z.number().int().min(1).optional().describe("Lire à partir de cette page."),
    autourExtrait: z.number().int().min(1).optional().describe("Lire autour de cet extrait déjà donné (son numéro)."),
  }),
  search_image: z.object({
    requete: z.string().min(1).max(MAX_QUERY_LENGTH).describe("Les images à trouver, en langage courant."),
    limite: z.number().int().min(1).max(MAX_IMAGES).default(8).describe("Nombre d'images au plus."),
    projet: filters.projet,
  }),
  get_block_spec: z.object({
    type: z.enum(BLOCK_TYPES).describe("Le type du bloc."),
  }),
  validate_block: z.object({
    block: z.string().min(1).max(20_000).describe(`Le JSON du bloc, sans la clôture \`\`\`${BLOCK_LANGUAGE}.`),
  }),
  view_file: z.object({
    id: z.string().min(1).describe("Identifiant du fichier joint, donné par sa trace [Fichier joint : …, id …]."),
  }),
};

type ToolName = keyof typeof inputs;

const descriptions: Record<ToolName, string> = {
  search: "Recherche des extraits pertinents dans les documents de l'utilisateur. Renvoie des extraits numérotés à citer.",
  list_documents: "Liste les documents de l'utilisateur (identifiant, nom, format, date d'import, projets), filtrés et triés.",
  read_document: "Lit la suite d'un document, à partir d'une page ou autour d'un extrait déjà donné. Renvoie des extraits numérotés à citer.",
  search_image: "Cherche des images (photos, schémas, scans) parmi les documents de l'utilisateur, quand il veut voir des images plutôt qu'une réponse documentée. Renvoie pour chaque image son identifiant, son nom et une courte description ; rien n'est montré à l'utilisateur : affiche celles que tu retiens avec un bloc gallery.",
  get_block_spec: "Donne le schéma complet d'un bloc de mise en page et un exemple, avant de l'utiliser.",
  validate_block: "Vérifie un bloc de mise en page avant de l'écrire dans ta réponse : renvoie « ok » ou ses erreurs.",
  view_file: "Montre à nouveau un fichier joint plus tôt dans cette conversation (image, PDF, DOCX, TXT).",
};

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json: Record<string, unknown> = z.toJSONSchema(schema, { io: "input" });
  delete json.$schema;
  return json;
}

export const AGENT_TOOLS: ToolDefinition[] = (Object.keys(inputs) as ToolName[]).map((name) => ({
  name,
  description: descriptions[name],
  inputSchema: jsonSchema(inputs[name]),
}));

/** The documents of the conversation scope, narrowed by the model's filters (which can never widen it). */
async function scopedWhere(context: AgentContext, filter: Partial<z.infer<typeof inputs.list_documents>>): Promise<Prisma.DocumentWhereInput> {
  const scope = await getConversationScope(context.conversationId);
  if (!scope || scope.userId !== context.userId) return { id: { in: [] } };

  const { projet, depuis, jusqua, types, nom } = filter;
  const inProject = { name: projet, userId: scope.userId };

  return {
    AND: [
      documentScopeWhere(scope),
      projet ? { OR: [{ ownerProject: inProject }, { projects: { some: { project: inProject } } }] } : {},
      depuis || jusqua ? {
        createdAt: {
          ...(depuis ? { gte: new Date(`${depuis}T00:00:00.000Z`) } : {}),
          ...(jusqua ? { lte: new Date(`${jusqua}T23:59:59.999Z`) } : {}),
        },
      } : {},
      types?.length ? { format: { in: types.map((type) => type.toUpperCase()) } } : {},
      nom ? { displayName: { contains: nom, mode: "insensitive" } } : {},
    ],
  };
}

async function searchTool(input: z.infer<typeof inputs.search>, context: AgentContext, sources: SourceRegistry, search: SearchDocuments): Promise<string> {
  const excerpts = await search({
    query: input.requete,
    documents: await documentFilter(context.userId, await scopedWhere(context, input)),
    userId: context.userId,
    parameters: context.parameters,
    translationModel: context.translationModel,
  });

  if (excerpts.length === 0) return "Aucun extrait trouvé.";

  // The most relevant first, as many as TOOL_RESULT_MAX_CHARS holds (the first one cut if it is longer alone).
  const kept: Excerpt[] = [];
  let length = 0;
  for (const excerpt of excerpts) {
    if (length + excerpt.text.length > TOOL_RESULT_MAX_CHARS) {
      if (kept.length === 0) kept.push({ ...excerpt, text: excerpt.text.slice(0, TOOL_RESULT_MAX_CHARS) });
      break;
    }
    kept.push(excerpt);
    length += excerpt.text.length;
  }

  return formatExcerpts(sources.add(kept));
}

/** One image per document, the best scored first (the search sorts its excerpts), among the scope's shown images. */
async function searchImages(input: z.infer<typeof inputs.search_image>, context: AgentContext, search: SearchDocuments): Promise<string> {
  const where: Prisma.DocumentWhereInput = {
    AND: [
      await scopedWhere(context, { projet: input.projet }),
      { format: { in: IMAGE_FORMATS } },
      // Found without content by the vision model: never shown. Null: never classified.
      { OR: [{ emptyContent: null }, { emptyContent: false }] },
      // What /api/documents/[documentId] serves inline: a Drive file opens in Drive, not in an <img>.
      { sourceType: "LOCAL", storagePath: { not: null } },
    ],
  };
  const { retrieval } = context.parameters;
  const excerpts = await search({
    query: input.requete,
    documents: await documentFilter(context.userId, where),
    userId: context.userId,
    // Several excerpts can come from one image: enough of them for the limit once deduplicated.
    parameters: { ...context.parameters, retrieval: { ...retrieval, topK: Math.max(retrieval.topK, input.limite * 2) } },
    translationModel: context.translationModel,
  });

  const best = new Map<string, Excerpt>();
  for (const excerpt of excerpts) if (!best.has(excerpt.documentId)) best.set(excerpt.documentId, excerpt);
  const found = [...best.values()].slice(0, input.limite);

  if (found.length === 0) return "Aucune image trouvée.";

  return formatDocumentList(found.map((excerpt) =>
    `id: ${excerpt.documentId} | nom: ${excerpt.documentName} | description: ${excerptPreview(excerpt.text)}`));
}

async function listerDocuments(input: z.infer<typeof inputs.list_documents>, context: AgentContext): Promise<string> {
  const documents = await prisma.document.findMany({
    where: await scopedWhere(context, input),
    orderBy: input.tri === "nom" ? { displayName: "asc" } : { createdAt: input.tri === "recent" ? "desc" : "asc" },
    take: input.limite,
    select: {
      id: true, displayName: true, format: true, createdAt: true,
      ownerProject: { select: { name: true } },
      projects: { select: { project: { select: { name: true } } } },
    },
  });

  if (documents.length === 0) return "Aucun document.";

  return formatDocumentList(documents.map((document) => {
    const projects = [document.ownerProject?.name, ...document.projects.map(({ project }) => project.name)].filter(Boolean);
    return [
      `id: ${document.id}`,
      `nom: ${document.displayName}`,
      `format: ${document.format}`,
      `importé le ${document.createdAt.toISOString().slice(0, 10)}`,
      `projets: ${projects.length > 0 ? projects.join(", ") : "aucun"}`,
    ].join(" | ");
  }));
}

async function lireDocument(input: z.infer<typeof inputs.read_document>, context: AgentContext, sources: SourceRegistry): Promise<ToolResultBody> {
  const document = await prisma.document.findFirst({
    where: { AND: [await scopedWhere(context, {}), { id: input.id }] },
    select: { id: true, displayName: true },
  });

  if (!document) return { content: "Document introuvable.", isError: true };

  let from: Prisma.ChunkWhereInput = {};
  if (input.autourExtrait !== undefined) {
    const excerpt = sources.get(input.autourExtrait);
    if (excerpt?.documentId !== document.id) return { content: `L'extrait ${input.autourExtrait} ne vient pas de ce document.`, isError: true };

    const chunk = await prisma.chunk.findFirst({ where: { id: excerpt.chunkId, documentId: document.id }, select: { position: true } });
    // A little before the excerpt: its beginning and what leads to it.
    from = { position: { gte: Math.max(0, (chunk?.position ?? 0) - 2) } };
  } else if (input.page !== undefined) {
    from = { pageNumber: { gte: input.page } };
  }

  const chunks = await prisma.chunk.findMany({
    where: { documentId: document.id, ...from },
    orderBy: { position: "asc" },
    // More than TOOL_RESULT_MAX_CHARS holds whatever the chunk size.
    take: 200,
    select: { id: true, position: true, pageNumber: true, text: true },
  });

  if (chunks.length === 0) return { content: "Aucun texte à cet endroit du document.", isError: true };

  const first = chunks[0]!;
  const excerpt: Excerpt = {
    documentId: document.id,
    documentName: document.displayName,
    chunkId: first.id,
    chunkPage: first.pageNumber,
    firstPage: first.pageNumber,
    lastPage: first.pageNumber,
    lastPosition: first.position,
    text: first.text,
    score: 0,
  };
  let truncated = chunks.length === 200;

  for (const chunk of chunks.slice(1)) {
    if (excerpt.text.length >= TOOL_RESULT_MAX_CHARS) {
      truncated = true;
      break;
    }
    excerpt.text = excerpt.lastPage === chunk.pageNumber ? joinChunks(excerpt.text, chunk.text) : `${excerpt.text}\n\n${chunk.text}`;
    excerpt.lastPage = chunk.pageNumber;
    excerpt.lastPosition = chunk.position;
  }

  if (excerpt.text.length > TOOL_RESULT_MAX_CHARS) {
    excerpt.text = excerpt.text.slice(0, TOOL_RESULT_MAX_CHARS);
    truncated = true;
  }

  const next = excerpt.lastPage === null ? "" : ` : relis à partir de la page ${excerpt.lastPage} pour la suite`;
  return { content: formatExcerpts(sources.add([excerpt])) + (truncated ? `\n\nLa suite du document n'est pas affichée${next}.` : "") };
}

// label: the step shown for the call once done (view_file: the file's name).
export type ToolOutcome = ToolResult & { label?: string };
type ToolResultBody = Omit<ToolOutcome, "callId">;

/**
 * Runs a tool asked by the model, in the conversation scope only. Never throws: a bad input, an unknown document or a
 * failure is answered to the model as an error, so it can carry on.
 */
export async function runTool(call: ToolCall, context: AgentContext, sources: SourceRegistry, search: SearchDocuments = searchDocuments): Promise<ToolOutcome> {
  const body = async (): Promise<ToolResultBody> => {
    if (!Object.hasOwn(inputs, call.name)) return { content: `Outil inconnu : ${call.name}.`, isError: true };

    const name = call.name as ToolName;
    const parsed = inputs[name].safeParse(call.input);
    if (!parsed.success) return { content: `Arguments invalides : ${z.prettifyError(parsed.error)}`, isError: true };

    switch (name) {
      case "search":
        return { content: await searchTool(parsed.data as z.infer<typeof inputs.search>, context, sources, search) };
      case "list_documents":
        return { content: await listerDocuments(parsed.data as z.infer<typeof inputs.list_documents>, context) };
      case "read_document":
        return lireDocument(parsed.data as z.infer<typeof inputs.read_document>, context, sources);
      case "search_image":
        return { content: await searchImages(parsed.data as z.infer<typeof inputs.search_image>, context, search) };
      case "get_block_spec":
        return { content: blockSpec((parsed.data as z.infer<typeof inputs.get_block_spec>).type) };
      case "validate_block": {
        const { errors } = parseBlock((parsed.data as z.infer<typeof inputs.validate_block>).block);
        return { content: errors ? `Bloc invalide :\n${errors.map((error) => `- ${error}`).join("\n")}` : "ok" };
      }
      case "view_file":
        return viewAttachment((parsed.data as z.infer<typeof inputs.view_file>).id, {
          conversationId: context.conversationId,
          userId: context.userId,
          accepts: context.accepts ?? { images: false, documents: false },
        }, TOOL_RESULT_MAX_CHARS);
    }
  };

  try {
    return { callId: call.id, ...(await body()) };
  } catch (error) {
    console.error(`[agent] tool ${call.name} failed`, error);
    return { callId: call.id, content: "L'outil a échoué : réessaie autrement ou réponds avec ce que tu sais.", isError: true };
  }
}
