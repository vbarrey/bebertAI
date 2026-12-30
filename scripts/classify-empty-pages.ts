/**
 * Classifies the images the vision model read before it gave its verdict (Document.emptyContent null) from their
 * stored description, without reading the images again: the empty ones lose their chunks and vectors, as if indexed
 * now. Idempotent: the images classified are not sent again.
 * npm run classify:empty-pages -- [--dry-run] [--limit N] [--concurrency N] [--input-price $/Mtok] [--output-price $/Mtok]
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import { IndexingStatus, type Prisma } from "@prisma/client";

import { createLimiter } from "@/lib/concurrency";
import { markDocumentEmpty } from "@/lib/mutations/chunk";
import { IMAGE_FORMATS } from "@/lib/pipeline/parameters";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { prisma } from "@/lib/prisma";
import { DESCRIPTION_PROMPT, describesEmptyImage } from "@/lib/rag/indexing/vision";
import type { ExtractionParameters } from "@/lib/pipeline/parameters";

// Read by the vision model (its signature names it), not classified, not being indexed.
export const UNCLASSIFIED_WHERE: Prisma.DocumentWhereInput = {
    format: { in: [...IMAGE_FORMATS] },
    emptyContent: null,
    chunkedWith: { contains: '"vision":' },
    indexingStatus: { in: [IndexingStatus.PROCESSED, IndexingStatus.NEEDREINDEX] },
};

// About 3.5 characters a token in these texts; the answer is {"contenu":"informatif"}.
const CHARACTERS_PER_TOKEN = 3.5;
const OUTPUT_TOKENS = 12;
const EXAMPLES = 20;

/**
 * What the vision model read, from the first chunk of an image (buildImageBlocks: name, file, metadata, a blank line,
 * the reading). Null when people wrote metadata on it, informative whatever it shows, or when nothing was read.
 */
export function visionText(chunk: string): string | null {
    const separator = chunk.indexOf("\n\n");
    if (separator < 0) return null;
    const header = chunk.slice(0, separator).split("\n");
    return header.length > 2 ? null : chunk.slice(separator + 2).trim() || null;
}

type Page = { id: string; userId: string; displayName: string; description: string | null };
type Classify = (vision: ExtractionParameters["vision"], description: string) => Promise<boolean>;

export type ClassifyOptions = {
    dryRun: boolean;
    limit?: number;
    concurrency: number;
    prices: { input: number; output: number };
    classify?: Classify;
    log?: (line: string) => void;
};

export async function classifyEmptyPages({ dryRun, limit, concurrency, prices, classify = describesEmptyImage, log = console.log }: ClassifyOptions) {
    const { parameters } = await getPipelineConfig();
    const { vision } = parameters.extraction;
    if (!vision.modelName) throw new Error("Aucun modèle de vision dans le pipeline (Administration > Pipeline).");

    const documents = await prisma.document.findMany({
        where: UNCLASSIFIED_WHERE,
        select: { id: true, userId: true, displayName: true, chunks: { where: { position: 0 }, select: { text: true } } },
        orderBy: { createdAt: "asc" },
        take: limit,
    });
    const pages: Page[] = documents.map(({ chunks, ...document }) => ({ ...document, description: chunks[0] ? visionText(chunks[0].text) : null }));
    const asked = pages.filter((page) => page.description !== null);

    const inputTokens = asked.reduce((sum, page) => sum + (DESCRIPTION_PROMPT.length + page.description!.length) / CHARACTERS_PER_TOKEN, 0);
    const cost = (inputTokens * prices.input + asked.length * OUTPUT_TOKENS * prices.output) / 1e6;
    log(`${pages.length} image(s) à classer, ${asked.length} description(s) envoyée(s) à ${vision.modelName} ` +
        `(~${Math.round(inputTokens)} tokens en entrée) : coût estimé ${cost.toFixed(2)} $.`);

    const empty: Page[] = [];
    const informative: Page[] = [];
    const failed: { page: Page; error: unknown }[] = [];
    const slot = createLimiter(concurrency);
    let done = 0;

    await Promise.all(pages.map((page) => slot(async () => {
        try {
            const isEmpty = page.description !== null && await classify(vision, page.description);
            (isEmpty ? empty : informative).push(page);

            if (!dryRun) {
                // Not an image an indexing claimed meanwhile: it gives its own verdict.
                const where = { emptyContent: null, indexingStatus: { in: [IndexingStatus.PROCESSED, IndexingStatus.NEEDREINDEX] } };
                if (isEmpty) await markDocumentEmpty(page, {}, where);
                else await prisma.document.updateMany({ where: { ...where, id: page.id }, data: { emptyContent: false } });
            }
        } catch (error) {
            failed.push({ page, error });
        }
        if (++done % 500 === 0) log(`${done}/${pages.length}…`);
    })));

    const examples = (label: string, list: Page[]) => {
        log(`\n${label} : ${list.length}`);
        for (const page of list.slice(0, EXAMPLES)) log(`  ${page.displayName} — ${(page.description ?? "(métadonnées ou rien de lu)").replace(/\s+/g, " ").slice(0, 160)}`);
    };
    examples("Vides", empty);
    examples("Informatives", informative);
    if (failed.length) {
        log(`\nÉchecs (laissées à classer, relancez le script) : ${failed.length}`);
        for (const { page, error } of failed.slice(0, EXAMPLES)) log(`  ${page.displayName} — ${error instanceof Error ? error.message : String(error)}`);
    }
    log(dryRun ? "\n--dry-run : rien n'a été modifié." : `\n${empty.length} page(s) marquée(s) sans contenu, leurs chunks et vecteurs supprimés.`);

    return { empty: empty.map(({ id }) => id), informative: informative.map(({ id }) => id), failed: failed.length };
}

if (require.main === module) {
    const { values } = parseArgs({
        options: {
            "dry-run": { type: "boolean", default: false },
            limit: { type: "string" },
            concurrency: { type: "string", default: "8" },
            // Claude Haiku 5.5's prices, in $ per million tokens.
            "input-price": { type: "string", default: "0.10" },
            "output-price": { type: "string", default: "0.50" },
        },
    });

    classifyEmptyPages({
        dryRun: values["dry-run"],
        limit: values.limit ? Number(values.limit) : undefined,
        concurrency: Number(values.concurrency),
        prices: { input: Number(values["input-price"]), output: Number(values["output-price"]) },
    })
        .then(({ failed }) => process.exit(failed ? 1 : 0))
        .catch((error) => {
            console.error(error);
            process.exit(1);
        });
}
