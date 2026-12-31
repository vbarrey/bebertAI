import { AIProviderClient } from "@/lib/ai/provider";
import { createProviderClient } from "@/lib/ai/provider-factory";
import { prisma } from "@/lib/prisma";
import { PipelineCapabilities } from "./capabilities";
import { ExtractionParameters, OCR_READING_VERSION, PipelineParameters, VisionModel } from "./parameters"
import { PipelineSetupError } from "@/lib/ai/chat/error-message";

export type PipelineConfig = {
    parameters: PipelineParameters; // Stored in Prisma database - Contains parameters that can be tunes for each steps of the pipeline (size of chunks, models for embedding or generating etc...)
    capabilities: PipelineCapabilities; // Derived from app itself - Contains all that the app capabilities, the things it could do for each step (supported document types, chunking strategy etc...)
}

/**
 * The client of the provider configured for a pipeline step, built from the database at each call: a provider
 * created or changed since the start of this process is the one used. With an explicit error when the pipeline was
 * never configured (default "..." placeholders) or points to an unknown provider or model. The models are the
 * synchronized ones: the provider itself is not asked at each request.
 */
export async function getPipelineProvider(
    { providerId, modelName }: { providerId: string; modelName: string },
    step: string,
): Promise<AIProviderClient> {
    const stored = await prisma.aIProvider.findUnique({
        where: { id: providerId },
        include: { models: { where: { name: modelName }, select: { enabled: true } } },
    });

    if (!stored) {
        throw new PipelineSetupError(
            `Pipeline non configuré pour l'étape « ${step} » : provider "${providerId}" inconnu (modèle "${modelName}"). ` +
            `L'administrateur doit le configurer (Administration > Pipeline).`,
        );
    }

    // Disabled by an admin: kept by the pipeline or a conversation that picked it before.
    if (!stored.enabled) {
        throw new PipelineSetupError(`Le fournisseur « ${stored.name} » (étape « ${step} ») est désactivé : un administrateur doit l'activer (Administration > Fournisseurs et modèles) ou en choisir un autre.`);
    }

    if (!stored.models[0]) {
        throw new PipelineSetupError(`Le modèle « ${modelName} » (étape « ${step} ») n'est plus proposé par « ${stored.name} » : un administrateur doit synchroniser ses modèles (Administration > Fournisseurs et modèles) ou en choisir un autre.`);
    }

    if (!stored.models[0].enabled) {
        throw new PipelineSetupError(`Le modèle « ${modelName} » (étape « ${step} ») est désactivé : un administrateur doit l'activer (Administration > Fournisseurs et modèles) ou en choisir un autre.`);
    }

    return createProviderClient(stored);
}

/** The vision model of the images' chunkingSignature, undefined when none is set. */
export async function getVisionModel({ vision }: Pick<ExtractionParameters, "vision">): Promise<VisionModel | undefined> {
    if (!vision.modelName) return undefined;

    // A provider gone since: the extraction fails anyway (getPipelineProvider).
    const providerType = async (providerId: string) =>
        (await prisma.aIProvider.findUnique({ where: { id: providerId }, select: { type: true } }))?.type ?? providerId;

    // The "vision" mode keeps the signature it had before the "ocr" mode existed.
    return {
        providerType: await providerType(vision.providerId),
        modelName: vision.modelName,
        ...(vision.mode === "ocr"
            ? {
                mode: "ocr",
                description: { providerType: await providerType(vision.description.providerId), modelName: vision.description.modelName },
                version: OCR_READING_VERSION,
            }
            : {}),
    };
}
