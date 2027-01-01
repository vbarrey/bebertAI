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

const gallery = z.strictObject({
  type: z.literal("gallery"),
  title,
  items: z.array(z.strictObject({ documentId, caption: text(200).optional() })).min(1).max(12),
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
    // An image shows its thumbnail.
    kind: z.enum(["image", "text"]).optional(),
  })).min(1).max(12),
});

const comparison = z.strictObject({
  type: z.literal("comparison"),
  title,
  columns: z.array(z.strictObject({ label: text(60) })).min(2).max(4),
  rows: z.array(z.strictObject({ label: text(60), values: z.array(z.string().trim().max(200)) })).min(1).max(20),
}).refine(
  (block) => block.rows.every((row) => row.values.length === block.columns.length),
  { message: "Chaque ligne doit avoir autant de valeurs que de colonnes", path: ["rows"] },
);

export const BLOCK_SCHEMA = z.discriminatedUnion("type", [gallery, timeline, documents, comparison]);

export type Block = z.infer<typeof BLOCK_SCHEMA>;
export type BlockOf<T extends Block["type"]> = Extract<Block, { type: T }>;

/** The block of this JSON, or its errors in French ("items.0.documentId : …"). */
export function parseBlock(json: string): { block: Block; errors?: never } | { block?: never; errors: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { errors: ["JSON invalide"] };
  }

  const parsed = BLOCK_SCHEMA.safeParse(value, { error: z.locales.fr().localeError });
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
export function splitBlocks(content: string, { streaming = false } = {}): AnswerSegment[] {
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

    if (block) {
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

/** The page of a document: the file itself, at its page for a PDF. Only ever from an id, never from a model URL. */
export function documentHref(documentId: string, page?: number): string {
  return `/api/documents/${encodeURIComponent(documentId)}${page ? `#page=${page}` : ""}`;
}
