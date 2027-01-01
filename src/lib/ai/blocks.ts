// Shared by the agent's validate_block tool and the chat UI: keep it free of server imports.
import { z } from "zod";

/**
 * The blocks an answer may hold: a fenced code block of this language whose body is the JSON of one of BLOCK_SCHEMA.
 * The chat renders a valid one with its own components, an invalid one as the code block it is. Their text is plain
 * text and their documents are ids only, turned into links to the owner-only routes: never a URL written by the model.
 */
export const BLOCK_LANGUAGE = "bebert-block";

const text = (max: number) => z.string().trim().min(1).max(max);
// A document id as the tools give it (uuid): nothing to escape in a path.
const documentId = z.string().regex(/^[\w-]{1,64}$/, "Identifiant de document invalide");
const page = z.number().int().min(1).max(100_000);
const title = text(120).optional();
// An image shows its thumbnail.
const kind = z.enum(["image", "text"]).optional();
const documentRef = z.strictObject({ documentId, name: text(200), page: page.optional() });
const fraction = z.number().min(0).max(1);
// The number of a cited excerpt ("[2]"): the chat shows its page and outlines its zone, no id nor box to invent.
const source = z.number().int().min(1).max(50);
// A page is either an excerpt's (`source`, alone) or a document's (`documentId`, with its `page` and `box`).
const sourceOrDocument = [
  (ref: { source?: number; documentId?: string; page?: number; box?: unknown }) =>
    ref.source === undefined
      ? ref.documentId !== undefined
      : ref.documentId === undefined && ref.page === undefined && ref.box === undefined,
  { message: "Donner soit source seul, soit documentId" },
] as const;
// With a source: the exact words of the passage to outline, as the page writes them (not the whole excerpt).
const passage = text(300).optional();
const pageRef = z.strictObject({
  source: source.optional(),
  quote: passage,
  documentId: documentId.optional(),
  page: page.optional(),
  caption: text(200).optional(),
}).refine(...sourceOrDocument);

const gallery = z.strictObject({
  type: z.literal("gallery"),
  title,
  // page: a page of a PDF; an image has none.
  items: z.array(z.strictObject({ documentId, page: page.optional(), caption: text(200).optional() })).min(1).max(12),
});

const timeline = z.strictObject({
  type: z.literal("timeline"),
  title,
  items: z.array(z.strictObject({
    date: text(40),
    title: text(120),
    text: text(600).optional(),
    documentId: documentId.optional(),
    page: page.optional(),
  })).min(2).max(30),
});

const documents = z.strictObject({
  type: z.literal("documents"),
  title,
  items: z.array(z.strictObject({
    documentId,
    name: text(200),
    page: page.optional(),
    excerpt: text(400).optional(),
    kind,
  })).min(1).max(12),
});

const comparison = z.strictObject({
  type: z.literal("comparison"),
  title,
  // The header of the row labels' column ("Zone"), when there is one.
  rowHeader: text(60).optional(),
  columns: z.array(z.strictObject({ label: text(60) })).min(2).max(4),
  rows: z.array(z.strictObject({ label: text(60), values: z.array(z.string().trim().max(200)) })).min(1).max(20),
}).refine(
  (block) => block.rows.every((row) => row.values.length === block.columns.length),
  { message: "Chaque ligne doit avoir autant de valeurs que de colonnes", path: ["rows"] },
);

const quote = z.strictObject({
  type: z.literal("quote"),
  text: text(600),
  documentId,
  name: text(200),
  page: page.optional(),
  kind,
});

const pageZoom = z.strictObject({
  type: z.literal("page_zoom"),
  source: source.optional(),
  quote: passage,
  documentId: documentId.optional(),
  page: page.optional(),
  caption: text(200).optional(),
  // The area to show, in fractions of the image from its top left corner.
  box: z.strictObject({ x: fraction, y: fraction, width: fraction.positive(), height: fraction.positive() })
    .refine((box) => box.x + box.width <= 1 && box.y + box.height <= 1, { message: "La zone doit rester dans la page" })
    .optional(),
}).refine(...sourceOrDocument);

const people = z.strictObject({
  type: z.literal("people"),
  title,
  items: z.array(z.strictObject({
    name: text(120),
    role: text(120).optional(),
    dates: text(60).optional(),
    unit: text(120).optional(),
    text: text(400).optional(),
    documents: z.array(documentRef).max(5).optional(),
  })).min(1).max(12),
});

const chart = z.strictObject({
  type: z.literal("chart"),
  title,
  kind: z.enum(["bar", "line"]),
  unit: text(20).optional(),
  labels: z.array(text(40)).min(2).max(24),
  series: z.array(z.strictObject({ name: text(60), values: z.array(z.number().min(-1e12).max(1e12)) })).min(1).max(2),
}).refine(
  (block) => block.series.every((series) => series.values.length === block.labels.length),
  { message: "Chaque série doit avoir autant de valeurs que de libellés", path: ["series"] },
);

const steps = z.strictObject({
  type: z.literal("steps"),
  title,
  items: z.array(z.strictObject({
    title: text(120),
    text: text(400).optional(),
    status: z.enum(["done", "current", "todo"]).optional(),
  })).min(2).max(12),
});

const callout = z.strictObject({
  type: z.literal("callout"),
  tone: z.enum(["note", "warning", "uncertain"]),
  title,
  text: text(600),
});

const suggestions = z.strictObject({
  type: z.literal("suggestions"),
  items: z.array(text(120)).min(1).max(4),
});

const comparePages = z.strictObject({
  type: z.literal("compare_pages"),
  title,
  left: pageRef,
  right: pageRef,
});

export const BLOCK_SCHEMA = z.discriminatedUnion("type", [
  gallery, timeline, documents, comparison, quote, pageZoom, people, chart, steps, callout, suggestions, comparePages,
]);

export type Block = z.infer<typeof BLOCK_SCHEMA>;
export type BlockType = Block["type"];
export type BlockOf<T extends BlockType> = Extract<Block, { type: T }>;

/**
 * Each block: when to use it and its shape, one line of the prompt; with its JSON schema and example, the answer of
 * the agent's get_block_spec tool. The tests check each example against its schema.
 */
export const BLOCK_SPECS: { [T in BlockType]: { use: string; shape: string; example: BlockOf<T> } } = {
  gallery: {
    use: "montrer des images, ou des pages de PDF (page)",
    shape: "{title?, items: {documentId, page?, caption?}[1..12]}",
    example: { type: "gallery", title: "Chars", items: [{ documentId: "ID", caption: "Char Renault FT" }] },
  },
  timeline: {
    use: "des événements datés",
    shape: "{title?, items: {date, title, text?, documentId?, page?}[2..30]}",
    example: { type: "timeline", items: [{ date: "6 juin 1944", title: "Débarquement", documentId: "ID", page: 3 }, { date: "8 mai 1945", title: "Capitulation" }] },
  },
  documents: {
    use: "orienter vers plusieurs documents",
    shape: `{title?, items: {documentId, name, page?, excerpt?, kind?: "image"|"text"}[1..12]}`,
    example: { type: "documents", items: [{ documentId: "ID", name: "Rapport.pdf", page: 2, excerpt: "…", kind: "text" }] },
  },
  comparison: {
    use: "comparer en tableau",
    shape: "{title?, rowHeader?, columns: {label}[2..4] (les éléments comparés seulement), rows: {label, values: string[une par colonne]}[1..20]}",
    example: { type: "comparison", columns: [{ label: "A" }, { label: "B" }], rows: [{ label: "Prix", values: ["10 €", "12 €"] }] },
  },
  quote: {
    use: "citer mot pour mot un passage clé",
    shape: `{text (passage exact), documentId, name, page?, kind?: "image"|"text"}`,
    example: { type: "quote", text: "Le régiment quitte Verdun à l'aube.", documentId: "ID", name: "Journal de marche.pdf", page: 12 },
  },
  page_zoom: {
    use: "montrer sur la page un passage d'un extrait, encadré",
    shape: "{source: numéro de l'extrait cité, quote?: les mots exacts du passage à encadrer, tels qu'écrits sur la page (une ligne ou deux, pas l'extrait entier), caption?} ; sinon {documentId, page?, caption?}, la page sans cadre. Jamais de box devinée : le cadre vient de quote",
    example: { type: "page_zoom", source: 2, quote: "Tiger II: 1. Muster durch Luftschäden vernichtet.", caption: "Le premier Tiger II détruit" },
  },
  people: {
    use: "présenter des personnes",
    shape: "{title?, items: {name, role?, dates?, unit?, text?, documents?: {documentId, name, page?}[0..5]}[1..12]}",
    example: { type: "people", items: [{ name: "Jean Dupont", role: "Sergent", dates: "1890–1916", unit: "151e RI", text: "Cité à l'ordre du régiment.", documents: [{ documentId: "ID", name: "Fiche matricule.pdf", page: 1 }] }] },
  },
  chart: {
    use: "des chiffres à comparer ou à suivre dans le temps",
    shape: `{title?, kind: "bar"|"line", unit?, labels: string[2..24], series: {name, values: number[un par label]}[1..2]}`,
    example: { type: "chart", title: "Effectifs", kind: "bar", unit: "hommes", labels: ["1914", "1915", "1916"], series: [{ name: "Régiment", values: [3200, 2100, 1800] }] },
  },
  steps: {
    use: "une marche à suivre, des étapes",
    shape: `{title?, items: {title, text?, status?: "done"|"current"|"todo"}[2..12]}`,
    example: { type: "steps", items: [{ title: "Demander l'acte", status: "done" }, { title: "Attendre la réponse", text: "Environ un mois.", status: "current" }, { title: "Archiver", status: "todo" }] },
  },
  callout: {
    use: "une mise en garde, une incertitude, une remarque",
    shape: `{tone: "note"|"warning"|"uncertain", title?, text}`,
    example: { type: "callout", tone: "uncertain", title: "Date incertaine", text: "L'OCR lit 1914 ou 1944." },
  },
  suggestions: {
    use: "proposer des questions de suite, à la fin de la réponse",
    shape: "{items: string[1..4] de 120 caractères au plus}",
    example: { type: "suggestions", items: ["Quelles batailles a-t-il faites ?", "Montre-moi sa fiche matricule"] },
  },
  compare_pages: {
    use: "mettre deux pages côte à côte",
    shape: "{title?, left, right} ; chacun {source: numéro de l'extrait cité, quote?, caption?} ou {documentId, page?, caption?}",
    example: { type: "compare_pages", left: { source: 1, caption: "Avant" }, right: { documentId: "ID", page: 3, caption: "Après" } },
  },
};

export const BLOCK_TYPES = Object.keys(BLOCK_SPECS) as [BlockType, ...BlockType[]];

/** The full description of a block for the agent: its use, shape, JSON schema and an example. */
export function blockSpec(type: BlockType): string {
  const { use, shape, example } = BLOCK_SPECS[type];
  const schema = BLOCK_SCHEMA.options.find((option) => option.shape.type.value === type)!;
  const json: Record<string, unknown> = z.toJSONSchema(schema, { io: "input" });
  delete json.$schema;
  return `Bloc ${type}, pour ${use} : ${shape}\nSchéma JSON : ${JSON.stringify(json)}\nExemple (remplace les ID par ceux des outils) : ${JSON.stringify(example)}`;
}

/**
 * A comparison whose first column names the row labels ("Zone", then the compared items), its rows one value short:
 * models often write it so. That column becomes rowHeader.
 */
function withRowHeader(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const block = value as { type?: unknown; rowHeader?: unknown; columns?: unknown; rows?: unknown };
  if (block.type !== "comparison" || block.rowHeader !== undefined || !Array.isArray(block.columns) || !Array.isArray(block.rows)) return value;
  const columns = block.columns as { label?: unknown }[];
  const shortByOne = block.rows.length > 0 && block.rows.every((row) => Array.isArray((row as { values?: unknown })?.values)
    && (row as { values: unknown[] }).values.length === columns.length - 1);
  if (columns.length < 3 || !shortByOne || typeof columns[0]?.label !== "string") return value;
  return { ...block, rowHeader: columns[0].label, columns: columns.slice(1) };
}

/** The block of this JSON, or its errors in French ("items.0.documentId : …"). */
export function parseBlock(json: string): { block: Block; errors?: never } | { block?: never; errors: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { errors: ["JSON invalide"] };
  }

  const parsed = BLOCK_SCHEMA.safeParse(withRowHeader(value), { error: z.locales.fr().localeError });
  return parsed.success
    ? { block: parsed.data }
    : { errors: parsed.error.issues.map((issue) => `${issue.path.length > 0 ? `${issue.path.join(".")} : ` : ""}${issue.message}`) };
}

export type AnswerSegment =
  | { kind: "markdown"; text: string }
  | { kind: "block"; block: Block }
  // A block still being written: its fence is open while the answer streams.
  | { kind: "pending" };

const FENCE_OPEN = new RegExp(String.raw`^ {0,3}\`\`\`${BLOCK_LANGUAGE}[ \t]*\r?\n`, "m");
const FENCE_CLOSE = /^ {0,3}```[ \t]*\r?$/m;
// The last line of a streaming answer when it may be the start of a block fence ("```beb").
const PARTIAL_FENCE = /(?:^|\n) {0,3}```([\w-]+)$/;

/**
 * The answer cut around its valid blocks. An invalid block stays in the Markdown, shown as a code block; a fence still
 * open ends the answer with a pending segment while it streams, else reads to the end like Markdown does.
 */
export function splitBlocks(content: string, { streaming = false, sourceCount = Infinity } = {}): AnswerSegment[] {
  const segments: AnswerSegment[] = [];
  let markdown = "";
  let rest = content;

  const flush = () => {
    if (markdown.trim()) segments.push({ kind: "markdown", text: markdown });
    markdown = "";
  };

  for (let open = FENCE_OPEN.exec(rest); open; open = FENCE_OPEN.exec(rest)) {
    const bodyStart = open.index + open[0].length;
    const close = FENCE_CLOSE.exec(rest.slice(bodyStart));

    if (!close && streaming) {
      markdown += rest.slice(0, open.index);
      flush();
      segments.push({ kind: "pending" });
      return segments;
    }

    const body = close ? rest.slice(bodyStart, bodyStart + close.index) : rest.slice(bodyStart);
    const end = close ? bodyStart + close.index + close[0].length : rest.length;
    const { block } = parseBlock(body);

    // A block showing an excerpt the answer was not given is invalid too.
    if (block && blockSources(block).every((number) => number <= sourceCount)) {
      markdown += rest.slice(0, open.index);
      flush();
      segments.push({ kind: "block", block });
    } else {
      markdown += rest.slice(0, end);
    }
    rest = rest.slice(end);
  }

  const partial = streaming ? PARTIAL_FENCE.exec(rest) : null;
  if (partial && BLOCK_LANGUAGE.startsWith(partial[1]!)) {
    markdown += rest.slice(0, partial.index);
    flush();
    segments.push({ kind: "pending" });
    return segments;
  }

  markdown += rest;
  flush();
  return segments;
}

/** The excerpt numbers a block shows the pages of. */
export function blockSources(block: Block): number[] {
  const refs = block.type === "page_zoom" ? [block] : block.type === "compare_pages" ? [block.left, block.right] : [];
  return refs.flatMap((ref) => ref.source ?? []);
}

/** A page of a document as an image: a PDF page rendered by the server, the image itself for page 1 of an image. */
export function pageHref(documentId: string, page = 1): string {
  return `/api/documents/${encodeURIComponent(documentId)}/pages/${page}`;
}

/** A JPEG thumbnail of an image document or of page 1 of a PDF, local or in Drive. */
export function thumbnailHref(documentId: string, size = 512): string {
  return `/api/documents/${encodeURIComponent(documentId)}/thumbnail?size=${size}`;
}

/** The page of a document: the file itself, at its page for a PDF. Only ever from an id, never from a model URL. */
export function documentHref(documentId: string, page?: number): string {
  return `/api/documents/${encodeURIComponent(documentId)}${page ? `#page=${page}` : ""}`;
}
