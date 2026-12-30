import sharp from "sharp";
import { UnrecoverableError } from "bullmq";

import { supportsVision, type ImageDescription } from "@/lib/ai/tools";
import { userErrorMessage } from "@/lib/ai/chat/error-message";
import { getPipelineProvider } from "@/lib/pipeline/config";
import type { ExtractionParameters } from "@/lib/pipeline/parameters";

// Measured on archive scans with Claude Haiku: every page found by a precise question, 85 % by a vague one.
export const VISION_PROMPT =
    "Image à indexer pour une recherche documentaire (photo, schéma, document scanné…). Réponds en deux parties : " +
    "1) « Description : » une phrase en français (type d'image ou de document, sujet, date si visible ; « page vierge » " +
    "si l'image est vide) ; 2) « Transcription : » le texte lisible dans sa langue d'origine, sans inventer (rien s'il " +
    "n'y en a pas).";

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

export type DescribeImage = (vision: ExtractionParameters["vision"], image: Buffer) => Promise<ImageDescription>;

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
        }));
    } catch (error) {
        throw new Error(`Lecture de l'image par ${vision.modelName} : ${userErrorMessage(error, true)}`, { cause: error });
    }

    if (!description.text.trim()) {
        throw new Error(`Lecture de l'image par ${vision.modelName} : réponse vide.`);
    }

    return { text: description.text.trim(), truncated: description.truncated };
};
