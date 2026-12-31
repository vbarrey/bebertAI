import { AIProvider, AIProviderSource, AIProviderType, Capability } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AIProviderClient } from "./provider";
import { OllamaCloudProvider } from "./ollama-cloud/provider";
import { parseOllamaCloudConfig } from "./ollama-cloud/config";
import { AnthropicProvider } from "./anthropic/provider";
import { parseAnthropicConfig } from "./anthropic/config";
import { VoyageProvider } from "./voyage/provider";
import { parseVoyageConfig } from "./voyage/config";
import { GoogleProvider } from "./google/provider";
import { parseGoogleConfig } from "./google/config";
import { DeepInfraProvider, parseDeepInfraConfig } from "./deepinfra/provider";
import { OllamaLocalProvider } from "./ollama-local/provider";
import { OpenAICompatibleProvider, parseOpenAICompatibleConfig } from "./openai-compatible/provider";
import { decryptApiKey } from "./provider-access";
import { getIndexingQueue } from "@/lib/queue/indexing";
import { isGpuReleased } from "@/lib/queue/pause";

export function createProviderClient(stored: AIProvider): AIProviderClient {
  // Stored encrypted: the client calls the provider with the key itself.
  const provider = { ...stored, configuration: decryptApiKey(stored.configuration) };

  switch (provider.type) {
    case AIProviderType.OLLAMA_CLOUD:
      return new OllamaCloudProvider(provider.id, provider.name, parseOllamaCloudConfig(provider.configuration));
    case AIProviderType.ANTHROPIC:
      return new AnthropicProvider(provider.id, provider.name, parseAnthropicConfig(provider.configuration));
    case AIProviderType.VOYAGE:
      return new VoyageProvider(provider.id, provider.name, parseVoyageConfig(provider.configuration));
    case AIProviderType.GOOGLE:
      return new GoogleProvider(provider.id, provider.name, parseGoogleConfig(provider.configuration));
    case AIProviderType.DEEPINFRA:
      return new DeepInfraProvider(provider.id, provider.name, parseDeepInfraConfig(provider.configuration));
    case AIProviderType.OLLAMA_LOCAL:
      return new OllamaLocalProvider(provider.id, provider.name);
    case AIProviderType.OPENAI_COMPATIBLE:
      return new OpenAICompatibleProvider(
        provider.id,
        provider.name,
        parseOpenAICompatibleConfig(provider.configuration),
        provider.source === AIProviderSource.LOCAL ? () => isGpuReleased(getIndexingQueue()) : undefined,
      );
    default:
      throw new Error(`Type de fournisseur non supporté : ${provider.type}`);
  }
}

/**
 * Stores the models listed by the provider, keeping the models already stored as they are,
 * with whether they need usage credits when the provider tells (one request per model),
 * and deletes the ones it no longer lists.
 */
export async function syncProviderModels(provider: AIProvider, client: AIProviderClient): Promise<void> {
  const models = await client.models();
  const requiresCredits = client.requiresCredits
    ? await checkModelsAccess(client.requiresCredits.bind(client), models.map((model) => model.name))
    : [];
  const configuration = provider.configuration as { defaultModel?: string } | null;

  // The capability rows are shared: created first, a synchronization running alongside cannot create them twice.
  await Promise.all(
    Object.values(Capability).map((name) =>
      prisma.aIModelCapability.upsert({ where: { name }, create: { name }, update: {} }),
    ),
  );

  for (const [index, { capabilities = [], requiresCredits: listedRequiresCredits, ...model }] of models.entries()) {
    // Checked per model first, then what the provider lists; unknown (rate limited...) keeps what the last
    // synchronization found.
    const knownRequiresCredits = requiresCredits[index] ?? listedRequiresCredits;
    const access = knownRequiresCredits === undefined ? {} : { requiresCredits: knownRequiresCredits };
    // Added to the capabilities of the model: the ones set by hand stay.
    const reported = { capabilities: { connect: capabilities.map((name) => ({ name })) } };

    const pModel = await prisma.aIModel.upsert({
      where: { providerId_name: { providerId: provider.id, name: model.name } },
      create: { ...model, ...access, ...reported, providerId: provider.id },
      update: { ...access, ...reported },
    });

    if (configuration?.defaultModel === model.name) {
      await prisma.aIProvider.update({
        where: { id: provider.id },
        data: { defaultModelId: pModel.id },
      });
    }
  }

  // Gone from the provider: the conversations that used it go on with the pipeline model.
  // An empty list is rather a provider in trouble than every model removed: nothing is deleted then.
  if (models.length > 0) {
    await prisma.aIModel.deleteMany({
      where: { providerId: provider.id, name: { notIn: models.map((model) => model.name) } },
    });
  }
}

// Ollama Cloud refuses too many concurrent requests (429) on the free plan: 4 pass.
const ACCESS_CHECK_CONCURRENCY = 3;

async function checkModelsAccess(
  requiresCredits: (modelName: string) => Promise<boolean | undefined>,
  modelNames: string[],
): Promise<(boolean | undefined)[]> {
  const results: (boolean | undefined)[] = [];
  let next = 0;
  const worker = async () => {
    while (next < modelNames.length) {
      const index = next++;
      results[index] = await requiresCredits(modelNames[index]);
    }
  };
  await Promise.all(Array.from({ length: ACCESS_CHECK_CONCURRENCY }, worker));
  return results;
}
