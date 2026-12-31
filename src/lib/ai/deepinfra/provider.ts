import { Capability } from "@prisma/client";

import { AIModelInfo, ChatChunk } from "../types";
import { OpenAICompatibleError, OpenAICompatibleProvider } from "../openai-compatible/provider";

// DeepInfra's OpenAI-compatible API. Fixed: a user cannot make the server call another address.
const DEEPINFRA_HOST = "https://api.deepinfra.com/v1/openai";

// The embedding model also served by Ollama (qwen3-embedding:4b-q8_0): documents indexed on a machine with Ollama
// can be searched here (measured with npm run eval:compat). DeepInfra lists hundreds of models: only this one is offered.
const DEEPINFRA_MODELS: AIModelInfo[] = [
  { name: "Qwen/Qwen3-Embedding-4B", displayName: "Qwen3 Embedding 4B", family: "qwen3", parameterSize: "4B", capabilities: [Capability.EMBEDDING], requiresCredits: true },
];

export type DeepInfraConfiguration = { apiKey: string; defaultModel?: string };

export function parseDeepInfraConfig(config: unknown): DeepInfraConfiguration {
  const { apiKey, defaultModel } = (config ?? {}) as Record<string, unknown>;
  if (typeof apiKey !== "string" || !apiKey || (defaultModel != null && typeof defaultModel !== "string")) {
    throw new Error("Invalid DeepInfra configuration");
  }
  return { apiKey, defaultModel: defaultModel ?? undefined };
}

export class DeepInfraProvider extends OpenAICompatibleProvider {
  protected label = "DeepInfra";

  constructor(id: string, name: string, config: DeepInfraConfiguration) {
    super(id, name, { ...config, baseUrl: DEEPINFRA_HOST });
  }

  async models(): Promise<AIModelInfo[]> {
    return DEEPINFRA_MODELS;
  }

  async *chat(): AsyncGenerator<ChatChunk> {
    throw new OpenAICompatibleError("Seuls les modèles d'embedding de DeepInfra sont proposés. Choisissez un autre fournisseur pour la génération.");
  }

  // A two-letter embedding: a fraction of a cent.
  async checkApiKey(): Promise<void> {
    await this.embed({ model: DEEPINFRA_MODELS[0]!.name, input: ["ok"] });
  }

  async updateConfig(config: unknown): Promise<void> {
    this.config = { ...parseDeepInfraConfig(config), baseUrl: DEEPINFRA_HOST };
  }

  protected refusal(status: number, detail: string): string {
    if (status === 401 || status === 403) return "Clé API DeepInfra refusée.";
    if (status === 402) return "Crédit DeepInfra épuisé : ajoutez un moyen de paiement sur deepinfra.com.";
    return super.refusal(status, detail);
  }
}
