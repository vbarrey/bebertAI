"use client";

import Image from "next/image";

import type { ApiKeyProviderType } from "@/lib/mutations/aiProvider";

import { ProviderSourceIcon } from "./provider-source-icon";

type Props = {
  onSelect: (type: ApiKeyProviderType) => void;
  // Offers Ollama local: OLLAMA_URL is set on this server.
  ollamaLocal?: boolean;
};

// The types a provider can be created with: OpenAI has no client yet.
export const providerTypes = [
  { type: "OLLAMA_LOCAL", name: "Ollama local", description: "Modèles Ollama de cette machine, gratuits.", icon: "/icons/ollama.svg", source: "LOCAL" },
  { type: "OLLAMA_CLOUD", name: "Ollama Cloud", description: "Modèles Ollama hébergés sur ollama.com.", icon: "/icons/ollama.svg", source: "REMOTE" },
  { type: "ANTHROPIC", name: "Anthropic", description: "Modèles Claude, pour la génération.", icon: "/icons/anthropic.svg", source: "REMOTE" },
  { type: "VOYAGE", name: "Voyage AI", description: "Modèles d'embedding.", icon: "/icons/voyage.svg", source: "REMOTE" },
  { type: "GOOGLE", name: "Google Gemini", description: "Embedding Gemini, gratuit sur l'offre gratuite.", icon: "/icons/gemini.svg", source: "REMOTE" },
  { type: "DEEPINFRA", name: "DeepInfra", description: "Embedding Qwen3, le même modèle qu'Ollama local.", icon: "/icons/deepinfra.svg", source: "REMOTE" },
  { type: "OPENAI_COMPATIBLE", name: "Compatible OpenAI (vLLM, etc.)", description: "Un serveur à l'API OpenAI, à l'adresse de votre choix.", icon: "/icons/server.svg", source: "LOCAL" },
] as const;

export function ProviderTypeSelector({ onSelect, ollamaLocal = false }: Props) {
  return (
    <div className="grid grid-cols-2 gap-3 py-4">
      {providerTypes.filter(({ type }) => ollamaLocal || type !== "OLLAMA_LOCAL").map((provider) => (
        <button
          key={provider.type}
          type="button"
          onClick={() => onSelect(provider.type)}
          className="flex flex-col items-start gap-3 rounded-lg border p-4 text-left transition-colors hover:border-primary/40 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="flex w-full items-center justify-between">
            {/* Black logos: inverted on the dark theme. */}
            <Image src={provider.icon} alt="" width={28} height={28} className="dark:invert" />

            <ProviderSourceIcon source={provider.source} focusable={false} />
          </div>

          <div>
            <p className="text-sm font-medium">{provider.name}</p>

            <p className="mt-1 text-xs text-muted-foreground">{provider.description}</p>
          </div>
        </button>
      ))}
    </div>
  );
}
