import { PipelineParameters } from "./parameters";

// Provider and model of a step never configured.
export const UNSET = "...";

export const DEFAULT_SYSTEM_PROMPT = `Tu es l'assistant de Bebert AI.
Tu aides l'utilisateur à répondre à ses questions en utilisant les informations disponibles dans la conversation.
Certains messages système peuvent contenir du contexte provenant de la documentation de l'utilisateur. Lorsque ce contexte est fourni, utilise-le comme source d'information pour répondre à la question.
Si le contexte documentaire ne contient pas suffisamment d'informations pour répondre, indique-le plutôt que d'inventer des informations.`;

export const defaultPipelineParameters: PipelineParameters = {
    import: {
        storagePath: "./documents",
    },
    extraction: {
        ocrEnabled: false,
        ocrMinCharsPerPage: 50,
        ocrLanguages: ["fra", "eng"],
        vision: { mode: "vision", providerId: "", modelName: "", description: { providerId: "", modelName: "" } },
    },
    chunking: {
        chunkSize: 300,
        chunkOverlap: 50,
    },
    embedding: {
        providerId: UNSET,
        modelName: UNSET,
        sparse: {
            k: 1.2,
            b: 0.75,
            asciiFolding: true,
        },
    },
    retrieval: {
        topK: 5,
        // Measured with qwen3-embedding: a vague question scores about 0.55 with its passage, so 0.55 kept
        // 1 result out of 5 and 0.35 doubles the pages found without losing any on precise questions.
        scoreThreshold: 0.35,
        neighborChunks: 1,
        hybrid: {
            enabled: true,
            denseLimit: 20,
            sparseLimit: 20,
            rrfK: 60,
            sparseWeight: 1,
            translation: {
                providerId: "",
                modelName: "",
            },
        },
        rerank: {
            providerId: "",
            modelName: "",
            candidates: 20,
        },
    },
    generation: {
        providerId: UNSET,
        modelName: UNSET,
        temperature: 0.7,
        maxTokens: 1000,
        think: false,
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
    },
    agent: {
        enabled: false,
        maxToolRounds: 4,
    },
};
