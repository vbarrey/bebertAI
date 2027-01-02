import { z } from "zod";

const ImportParametersSchema = z.object({
    storagePath: z.string().min(1),
});

// Tesseract language code (fra, deu, deu_latf...): the format alone keeps it safe as a CLI argument.
export const OcrLanguageSchema = z.string().regex(/^[a-z]{3}(_[a-z]+)*$/, "Code de langue OCR invalide");

// Languages of the BM25 sparse vectors (Qdrant Snowball names): one named vector per language in the collection.
export const BM25_LANGUAGES = ["french", "english", "russian", "german"] as const;

export type Bm25Language = (typeof BM25_LANGUAGES)[number];

// Defaults keep parameters stored before these fields existed valid.
export const ExtractionParametersSchema = z.object({
    ocrEnabled: z.boolean(),
    // A PDF page whose native text has fewer letters/digits than this is OCRed.
    ocrMinCharsPerPage: z.number().int().nonnegative().default(50),
    ocrLanguages: z.array(OcrLanguageSchema).min(1).default(["fra", "eng"]),
    // How the PNG/JPEG images are read; no model: they are indexed from their name and metadata. "vision": the model
    // describes and transcribes the image. "ocr": the model (an OCR one) transcribes it, then the description model
    // describes it from the transcription.
    vision: z.object({
        mode: z.enum(["vision", "ocr"]).default("vision"),
        providerId: z.string().default(""),
        modelName: z.string().default(""),
        description: z.object({
            providerId: z.string().default(""),
            modelName: z.string().default(""),
        }).prefault({}),
    }).prefault({}).refine(
        ({ mode, modelName, description }) => mode !== "ocr" || !modelName || Boolean(description.modelName),
        { message: "Le mode « OCR + description » demande un modèle de description", path: ["description"] },
    ),
});

export type ExtractionParameters = z.infer<typeof ExtractionParametersSchema>;

const ChunkingParametersSchema = z.object({
    chunkSize: z.number().int().positive(),
    chunkOverlap: z.number().int().nonnegative(),
}).refine(
    ({ chunkSize, chunkOverlap }) => chunkOverlap < chunkSize,
    {
        message: "chunkOverlap must be smaller than chunkSize",
        path: ["chunkOverlap"],
    }
);

export type ChunkingParameters = z.infer<typeof ChunkingParametersSchema>;

// Documents and queries must share one model: vectors from different models are not comparable.
const EmbeddingParametersSchema = z.preprocess(
    // Parameters stored before the merge had { document, request }: keep the document model, the one the vectors were built with.
    (value) => value && typeof value === "object" && "document" in value ? value.document : value,
    z.object({
        providerId: z.string().min(1),
        modelName: z.string().min(1),
        // BM25 of the lexical search: changing these requires reindexing the documents.
        sparse: z.object({
            k: z.number().positive().default(1.2),
            b: z.number().min(0).max(1).default(0.75),
            // "resume" finds "résumé": users often type without accents.
            asciiFolding: z.boolean().default(true),
        }).prefault({}),
    }),
);

const RetrievalParametersSchema = z.object({
    topK: z.number().int().positive(),
    // Applied to the semantic search only: fused RRF scores are ranks, not similarities.
    scoreThreshold: z.number().min(0).max(1),
    // Chunks added before and after each result: a list cut by the chunker continues in the next chunk.
    neighborChunks: z.number().int().min(0).max(5).default(1),
    // Semantic and lexical (BM25) results fused by RRF; the query is translated into each BM25 language.
    hybrid: z.object({
        enabled: z.boolean().default(true),
        denseLimit: z.number().int().positive().default(20),
        sparseLimit: z.number().int().positive().default(20),
        rrfK: z.number().int().positive().default(60),
        // RRF weight of each lexical result list, the semantic one weighing 1.
        sparseWeight: z.number().nonnegative().default(1),
        // Empty: the generation model translates the query.
        translation: z.object({
            providerId: z.string().default(""),
            modelName: z.string().default(""),
        }).prefault({}),
    }).prefault({}),
    // "": no reranker. Not part of the index: changing it requires no reindexing.
    rerank: z.object({
        providerId: z.string().default(""),
        modelName: z.string().default(""),
        // Candidates fetched before the reranker keeps topK of them.
        candidates: z.number().int().positive().max(100).default(20),
    }).prefault({}),
});

const GenerationParametersSchema = z.object({
    providerId: z.string().min(1),
    modelName: z.string().min(1),
    temperature: z.number().min(0),
    maxTokens: z.number().int().positive(),
    // Reasoning models think before answering and the thoughts count in maxTokens.
    think: z.boolean().default(false),
    systemPrompt: z.string(),
});

export const PipelineParametersSchema = z.object({
    import: ImportParametersSchema,
    extraction: ExtractionParametersSchema,
    chunking: ChunkingParametersSchema,
    embedding: EmbeddingParametersSchema,
    retrieval: RetrievalParametersSchema,
    generation: GenerationParametersSchema,
    // The model may call read-only tools (search, list, read) when it can: off by default.
    agent: z.object({
        enabled: z.boolean().default(false),
        maxToolRounds: z.number().int().min(1).max(10).default(4),
    }).prefault({}),
});

export type PipelineParameters = z.infer<typeof PipelineParametersSchema>;

// Steps whose output is stored in the index: changing them makes the indexed documents stale.
export const REINDEX_STEPS = ["extraction", "chunking", "embedding"] as const satisfies readonly (keyof PipelineParameters)[];

// Raised when the code of the chunking changes (2: paragraphs merged up to chunkSize, chunk header embedded): the
// documents chunked before are chunked and embedded again by a reindex.
export const CHUNKING_VERSION = 2;

export const IMAGE_FORMATS = ["PNG", "JPEG"] as const;

export function usesVision(format: string, extraction: Pick<ExtractionParameters, "vision">): boolean {
    return (IMAGE_FORMATS as readonly string[]).includes(format) && Boolean(extraction.vision.modelName);
}

// The vision model as the signature knows it: by its provider type, the provider id being the instance's own (an
// image imported from a bundle read by the same model is not read, nor paid, again). The "ocr" mode adds its
// description model, the OCR model being the other fields, and its version (OCR_READING_VERSION).
export type VisionModel = {
    providerType: string;
    modelName: string;
    mode?: "ocr";
    description?: { providerType: string; modelName: string };
    version?: number;
};

// Raised when the code of the "ocr" reading changes (prompts, transcription kept): tells the images read before apart,
// without chunking anything again (CHUNKING_VERSION) nor counting them stale (sameChunking).
export const OCR_READING_VERSION = 1;

/**
 * The extraction and chunking a document's chunks were made with (Document.chunkedWith). Same signature as the
 * pipeline's: a reindex only embeds its chunks again, without the file, the OCR nor the chunking. The vision model
 * (getVisionModel) only counts for the images it read: changing it extracts the images again, nothing else, and the
 * signatures stored before it existed stay the same (JSON leaves the undefined vision out).
 */
export function chunkingSignature(
    parameters: Pick<PipelineParameters, "extraction" | "chunking">,
    format = "",
    vision?: VisionModel,
    version: number = CHUNKING_VERSION,
): string {
    return JSON.stringify({
        version,
        extraction: {
            ...ExtractionParametersSchema.parse(parameters.extraction),
            vision: (IMAGE_FORMATS as readonly string[]).includes(format) && vision?.modelName ? vision : undefined,
        },
        chunking: ChunkingParametersSchema.parse(parameters.chunking),
    });
}

const READING = "\u0000reading";

/**
 * Whether chunks signed `stored` are the ones the pipeline makes now (`current`, from chunkingSignature). An image read
 * by a vision model, or by OCR and description, counts as read whatever the reading the pipeline does now: changing
 * it reads no image again, "Relire toutes les images" does.
 */
export function sameChunking(stored: string | null, current: string): boolean {
    if (stored === null) return false;
    if (stored === current) return true;
    const reading = anyReading(current);
    return reading !== undefined && stored.length > reading.startsWith.length + reading.endsWith.length
        && stored.startsWith(reading.startsWith) && stored.endsWith(reading.endsWith);
}

/** The start and end of the signatures equal to `current` but for their reading, undefined when `current` has none. */
export function anyReading(current: string): { startsWith: string; endsWith: string } | undefined {
    if (!current.includes('"vision":')) return undefined;
    const parsed = JSON.parse(current);
    parsed.extraction.vision = READING;
    const [startsWith, endsWith] = JSON.stringify(parsed).split(JSON.stringify(READING));
    return { startsWith, endsWith };
}

// Without the vision model (JSON leaves undefined out): changing it only sends the images back to indexing.
function indexedParameters(parameters: PipelineParameters): string {
    return JSON.stringify(REINDEX_STEPS.map((step) => step === "extraction" ? { ...parameters.extraction, vision: undefined } : parameters[step]));
}

export function requiresReindex(previous: PipelineParameters, next: PipelineParameters): boolean {
    return indexedParameters(previous) !== indexedParameters(next);
}

export function requiresImageReindex(previous: PipelineParameters, next: PipelineParameters): boolean {
    return JSON.stringify(previous.extraction.vision) !== JSON.stringify(next.extraction.vision);
}
