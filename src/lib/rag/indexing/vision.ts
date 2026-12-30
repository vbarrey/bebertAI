import sharp from "sharp";
import { UnrecoverableError } from "bullmq";

import { supportsVision, type ImageDescription } from "@/lib/ai/tools";
import { userErrorMessage } from "@/lib/ai/chat/error-message";
import { getPipelineProvider } from "@/lib/pipeline/config";
import type { ExtractionParameters } from "@/lib/pipeline/parameters";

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

    if (!description && !transcription) return { text: answer.trim(), empty: false };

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

export type DescribeImage = (vision: ExtractionParameters["vision"], image: Buffer) => Promise<ImageReading>;

/**
 * The description and the transcription of the image by the pipeline's vision model. Throws with a message for the
 * admin: an image the model did not read must not look indexed.
 */
export const describeImage: DescribeImage = async (vision, image) => {
    const provider = await getPipelineProvider(vision, "vision");

    if (!supportsVision(provider)) {
        throw new UnrecoverableError(`« ${provider.name} » ne sait pas lire les images : l'administrateur doit choisir un autre modèle de vision (Administration > Pipeline).`);
    }

    // Turned upright from its EXIF orientation; a transparent PNG on white, not on the black of JPEG.
    const jpeg = await sharp(image)
        .rotate()
        .flatten({ background: "#ffffff" })
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();

    let description: ImageDescription;
    try {
        description = await retryWhileBusy(() => provider.describeImage({
            model: vision.modelName, image: jpeg, mimeType: "image/jpeg", prompt: VISION_PROMPT, maxTokens: MAX_TOKENS,
            format: VISION_FORMAT,
        }));
    } catch (error) {
        throw new Error(`Lecture de l'image par ${vision.modelName} : ${userErrorMessage(error, true)}`, { cause: error });
    }

    const { text, empty } = readVisionAnswer(description.text, description.truncated);
    if (!text) {
        throw new Error(`Lecture de l'image par ${vision.modelName} : réponse vide.`);
    }

    return { text, empty, truncated: description.truncated };
};

/** Whether the pipeline's vision model finds this stored description of an image empty: one short text request. */
export async function describesEmptyImage(vision: ExtractionParameters["vision"], description: string): Promise<boolean> {
    const provider = await getPipelineProvider(vision, "vision");
    let answer = "";
    await retryWhileBusy(async () => {
        answer = "";
        for await (const chunk of provider.chat({
            modelName: vision.modelName,
            messages: [{ role: "user", content: DESCRIPTION_PROMPT + description }],
            maxTokens: 50,
            format: DESCRIPTION_FORMAT,
        })) answer += chunk.content;
    });
    return (JSON.parse(answer) as VisionFields).contenu === "vide";
}
