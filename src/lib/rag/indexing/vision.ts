import sharp from "sharp";
import { UnrecoverableError } from "bullmq";

import { supportsVision, type ImageDescription, type VisionClient } from "@/lib/ai/tools";
import type { AIProviderClient } from "@/lib/ai/provider";
import { userErrorMessage } from "@/lib/ai/chat/error-message";
import { getPipelineProvider } from "@/lib/pipeline/config";
import type { ExtractionParameters } from "@/lib/pipeline/parameters";
import type { ImageMetadata } from "./indexing-utils";

// What the model calls "vide", in both prompts: the page is then indexed without chunk nor vector.
const EMPTY_DEFINITION =
    "« vide » pour une page vierge ou presque (taches, trous, marques de scan), un verso sans information, un " +
    "intercalaire, une mire ou une charte de numérisation, une page de garde sans texte ; « informatif » sinon : une " +
    "photo, un dessin, un schéma, un tableau ou un tampon lisible restent « informatif ».";

// Measured on archive scans with Claude Haiku: every page found by a precise question, 85 % by a vague one. Not in the
// chunking signature: changing it does not send the images already read back to the vision model.
export const VISION_PROMPT =
    "Image à indexer pour une recherche documentaire (photo, schéma, document scanné…). Réponds en JSON : " +
    "« description » : une phrase en français (type d'image ou de document, sujet, date si visible ; « page vierge » " +
    "si l'image est vide). « transcription » : le texte lisible dans sa langue d'origine, sans inventer (chaîne vide " +
    `s'il n'y en a pas). « contenu » : ${EMPTY_DEFINITION}`;

/** The vision prompt with what is known of the image: it helps to place the subject, never to fill the transcription. */
export function visionPrompt(context: ImageContext): string {
    return `${VISION_PROMPT}\n\nCe que l'on sait de l'image, pour situer son sujet dans la description seulement (rien n'en va dans la ` +
        `transcription, rien n'en est dit que l'image ne montre ou que ces lignes ne disent) :\n${contextLines(context).join("\n")}`;
}

const CONTENT = { type: "string", enum: ["informatif", "vide"] };

export const VISION_FORMAT = {
    type: "object",
    // The verdict last: given once the image is described.
    properties: { description: { type: "string" }, transcription: { type: "string" }, contenu: CONTENT },
    required: ["description", "transcription", "contenu"],
};

// For the images read before the verdict: their stored description is classified, the image is not read again.
export const DESCRIPTION_PROMPT =
    "Voici la description et la transcription d'une image scannée, faites par un modèle de vision. Réponds en JSON : " +
    `« contenu » : ${EMPTY_DEFINITION}\n\n`;

export const DESCRIPTION_FORMAT = { type: "object", properties: { contenu: CONTENT }, required: ["contenu"] };

type VisionFields = Partial<Record<"contenu" | "description" | "transcription", unknown>>;

// An answer cut by maxTokens is no JSON: its fields are read up to where it stops.
function partialFields(answer: string): VisionFields {
    const fields: VisionFields = {};
    for (const name of ["contenu", "description", "transcription"] as const) {
        const value = new RegExp(String.raw`"${name}"\s*:\s*"((?:[^"\\]|\\.)*)`).exec(answer)?.[1];
        if (value === undefined) continue;
        try {
            fields[name] = JSON.parse(`"${value.replace(/\\u[0-9a-fA-F]{0,3}$/, "")}"`);
        } catch {
            // Left out.
        }
    }
    return fields;
}

/**
 * The text indexed from the model's JSON answer, as it was before the verdict ("Description : …", "Transcription :
 * …"), and whether the image is empty. An answer that is not the JSON asked for is indexed as it is.
 */
export function readVisionAnswer(answer: string, truncated = false): { text: string; empty: boolean } {
    let fields: VisionFields;
    try {
        fields = JSON.parse(answer);
    } catch {
        fields = partialFields(answer);
    }
    const field = (value: unknown) => (typeof value === "string" ? value.trim() : "");
    const description = field(fields.description);
    const transcription = field(fields.transcription);

    if (!description && !transcription) {
        // Nothing to say of an empty page.
        return !truncated && fields.contenu === "vide" ? { text: "", empty: true } : { text: answer.trim(), empty: false };
    }

    return {
        text: [description && `Description : ${description}`, transcription && `Transcription : ${transcription}`].filter(Boolean).join("\n\n"),
        // A cut answer had more to say.
        empty: !truncated && fields.contenu === "vide",
    };
}

export const TRUNCATED_WARNING =
    "Transcription de l'image tronquée : le modèle de vision a atteint sa limite de longueur, la fin du texte n'est pas indexée.";

// Claude reads at most 1568 px on the long side: a larger image is only a heavier upload.
const MAX_SIDE = 1568;
const MAX_TOKENS = 3000;

// Rate limited (429) or overloaded (503, Anthropic's 529): waited out after the SDK's own retries, then the document
// fails and "Relancer les échecs" takes it again.
const BUSY_STATUSES = new Set([429, 503, 529]);
const BUSY_WAITS_MS = [10_000, 30_000, 60_000];

function isBusy(error: unknown): boolean {
    for (let current = error, depth = 0; current && depth < 5; depth++) {
        const status = (current as { status?: unknown }).status;
        if (typeof status === "number" && BUSY_STATUSES.has(status)) return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

/** Runs `call` again after each wait while the provider says it is busy; any other error is thrown at once. */
export async function retryWhileBusy<T>(call: () => Promise<T>, waits: readonly number[] = BUSY_WAITS_MS): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await call();
        } catch (error) {
            if (attempt >= waits.length || !isBusy(error)) throw error;
            await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
        }
    }
}

export type ImageReading = ImageDescription & { empty: boolean };

// What the reading knows of the image besides its pixels: given to the vision model, or to the description model.
export type ImageContext = { name: string; folder: string | null; metadata: ImageMetadata };

// Left by a download or an unzip in a folder's name ("… (Pzkpfw IV).zip.crdownload"): noise for the model.
const ARCHIVE_SUFFIXES = /(?:\.(?:zip|rar|7z|tar|gz|tgz|crdownload|part|download))+$/i;

/** The folder without the archive and download suffixes of its parts. */
export function cleanFolder(folder: string): string {
    return folder.split("/").map((part) => part.replace(ARCHIVE_SUFFIXES, "")).join("/");
}

/** The name, folder and metadata of the image, one per line. */
export function contextLines({ name, folder, metadata }: ImageContext): string[] {
    return [
        `Fichier : ${name}`,
        ...(folder ? [`Dossier : ${cleanFolder(folder)}`] : []),
        ...metadata.map(([label, value]) => `${label} : ${value}`),
    ];
}

export type DescribeImage = (vision: ExtractionParameters["vision"], image: Buffer, context: ImageContext) => Promise<ImageReading>;

// glm-ocr's own prompt: it transcribes, and answers "[Blank page…]" on a blank one.
export const OCR_PROMPT = "Text Recognition:";

export const OCR_DESCRIPTION_PROMPT =
    "Voici la transcription par OCR d'une image à indexer pour une recherche documentaire. Réponds en JSON : " +
    "« description » : une phrase en français (type d'image ou de document, sujet, date si visible ; « page vierge » " +
    "si l'image est vide), sans rien ajouter que la transcription, le nom du fichier, le dossier ou les métadonnées ne " +
    `disent. « contenu » : ${EMPTY_DEFINITION}`;

export const OCR_DESCRIPTION_FORMAT = {
    type: "object",
    properties: { description: { type: "string" }, contenu: CONTENT },
    required: ["description", "contenu"],
};

// The longest a reading may take: a busy local GPU is slow, a stuck one must not hold the slot.
const OCR_TIMEOUT_MS = 180_000;
const DESCRIPTION_TIMEOUT_MS = 90_000;
// What the description model is given of a long transcription: the start tells what the page is.
const DESCRIBED_CHARS = 3000;
// Ollama's context windows: an image of MAX_SIDE is about 2 100 tokens for glm-ocr, then MAX_TOKENS. With their
// default (32 768 tokens), glm-ocr alone takes 9,7 GB and Ollama unloads the embedding model at each image.
const OCR_CONTEXT = 5120;
// The prompt, 3 000 characters of transcription (up to 3 000 tokens for dense German figures) and the answer.
const DESCRIPTION_CONTEXT = 4096;
// One sentence and the verdict: a small model caught in a loop ("…verwaltungsverwaltung…") is cut short, its invalid
// answer asked once more at a higher temperature (at 0, the same loop again).
const DESCRIPTION_TOKENS = 200;
// The models stay loaded through a pause of the indexing (Ollama's default: 5 minutes).
const KEEP_ALIVE = "15m";

/**
 * `call` given a signal aborted after `ms`: the request is cancelled where the provider takes the signal (Ollama,
 * Anthropic), and given up anyway elsewhere.
 */
function withTimeout<T>(call: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([
        call(controller.signal),
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                reject(new Error(`pas de réponse en ${ms / 1000} s`));
                controller.abort();
            }, ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

async function visionProvider(model: { providerId: string; modelName: string }, step: string) {
    const provider = await getPipelineProvider(model, step);
    if (!supportsVision(provider)) {
        throw new UnrecoverableError(`« ${provider.name} » ne sait pas lire les images : l'administrateur doit choisir un autre modèle de ${step} (Administration > Pipeline).`);
    }
    return provider;
}

// Archive scans go past sharp's default 268 Mpx limit. A JPEG is decoded already shrunk for the resize below
// (shrink-on-load), so a larger limit does not cost its full size in memory.
const MAX_INPUT_PIXELS = 1_000_000_000;

// Turned upright from its EXIF orientation; a transparent PNG on white, not on the black of JPEG.
function uprightJpeg(image: Buffer): Promise<Buffer> {
    return sharp(image, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .flatten({ background: "#ffffff" })
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();
}

/**
 * The "ocr" mode: the OCR model transcribes the image, then the description model describes it in one sentence and
 * tells whether it is empty, from the transcription, the file name, the folder and the metadata. The transcription
 * indexed is the OCR's. An invalid description is asked once more.
 */
export async function readByOcr(
    ocr: VisionClient,
    describer: AIProviderClient,
    vision: ExtractionParameters["vision"],
    image: Buffer,
    context: ImageContext,
): Promise<ImageReading> {
    const jpeg = await uprightJpeg(image);

    let transcription: ImageDescription;
    try {
        transcription = await withTimeout((signal) => retryWhileBusy(() => ocr.describeImage({
            model: vision.modelName, image: jpeg, mimeType: "image/jpeg", prompt: OCR_PROMPT, maxTokens: MAX_TOKENS, temperature: 0,
            contextLength: OCR_CONTEXT, keepAlive: KEEP_ALIVE, signal,
        })), OCR_TIMEOUT_MS);
    } catch (error) {
        throw new Error(`OCR de l'image par ${vision.modelName} : ${userErrorMessage(error, true)}`, { cause: error });
    }
    // glm-ocr renders nothing for some blank pages: the description model tells from the rest.
    const text = transcription.text.trim();

    const prompt = [
        OCR_DESCRIPTION_PROMPT,
        ...contextLines(context),
        `Transcription :\n${text.slice(0, DESCRIBED_CHARS) || "(aucun texte reconnu)"}`,
    ].filter(Boolean).join("\n\n");

    const { modelName } = vision.description;
    for (let attempt = 1; ; attempt++) {
        let answer = "";
        try {
            await withTimeout((signal) => retryWhileBusy(async () => {
                answer = "";
                for await (const chunk of describer.chat({
                    modelName, messages: [{ role: "user", content: prompt }], maxTokens: DESCRIPTION_TOKENS, temperature: attempt === 1 ? 0 : 0.7, think: false,
                    format: OCR_DESCRIPTION_FORMAT, contextLength: DESCRIPTION_CONTEXT, repeatPenalty: 1.2, keepAlive: KEEP_ALIVE, signal,
                })) answer += chunk.content;
            }), DESCRIPTION_TIMEOUT_MS);
        } catch (error) {
            throw new Error(`Description de l'image par ${modelName} : ${userErrorMessage(error, true)}`, { cause: error });
        }

        let fields: VisionFields | null = null;
        try {
            fields = JSON.parse(answer);
        } catch {
            // Asked again.
        }
        const description = typeof fields?.description === "string" ? fields.description.trim() : "";
        if (description && (fields?.contenu === "vide" || fields?.contenu === "informatif")) {
            return {
                text: text ? `Description : ${description}\n\nTranscription : ${text}` : `Description : ${description}`,
                empty: !transcription.truncated && fields.contenu === "vide",
                truncated: transcription.truncated,
            };
        }
        if (attempt === 2) throw new Error(`Description de l'image par ${modelName} : réponse invalide (${answer.slice(0, 200) || "vide"}).`);
    }
}

/**
 * The description and the transcription of the image by the pipeline's reading: its vision model, or its OCR and
 * description models. Throws with a message for the admin: an image the model did not read must not look indexed.
 */
export const describeImage: DescribeImage = async (vision, image, context) => {
    if (vision.mode === "ocr") {
        return readByOcr(
            await visionProvider(vision, "OCR"),
            await getPipelineProvider(vision.description, "description des images"),
            vision, image, context,
        );
    }

    const provider = await visionProvider(vision, "vision");
    const jpeg = await uprightJpeg(image);

    let description: ImageDescription;
    try {
        description = await retryWhileBusy(() => provider.describeImage({
            model: vision.modelName, image: jpeg, mimeType: "image/jpeg", prompt: visionPrompt(context), maxTokens: MAX_TOKENS,
            format: VISION_FORMAT,
        }));
    } catch (error) {
        throw new Error(`Lecture de l'image par ${vision.modelName} : ${userErrorMessage(error, true)}`, { cause: error });
    }

    const { text, empty } = readVisionAnswer(description.text, description.truncated);
    if (!text && !empty) {
        throw new Error(`Lecture de l'image par ${vision.modelName} : réponse vide.`);
    }

    return { text, empty, truncated: description.truncated };
};

/** Whether the pipeline's reading model finds this stored description of an image empty: one short text request. */
export async function describesEmptyImage(vision: ExtractionParameters["vision"], description: string): Promise<boolean> {
    // The "ocr" mode's text model is its description one.
    const model = vision.mode === "ocr" ? vision.description : vision;
    const provider = await getPipelineProvider(model, "vision");
    let answer = "";
    await retryWhileBusy(async () => {
        answer = "";
        for await (const chunk of provider.chat({
            modelName: model.modelName,
            messages: [{ role: "user", content: DESCRIPTION_PROMPT + description }],
            maxTokens: 50,
            format: DESCRIPTION_FORMAT,
        })) answer += chunk.content;
    });
    return (JSON.parse(answer) as VisionFields).contenu === "vide";
}
