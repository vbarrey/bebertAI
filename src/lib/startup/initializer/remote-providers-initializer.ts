import { AIProvider, AIProviderType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AIInitializer } from "../AIInitializer";
import { createProviderClient, syncProviderModels } from "@/lib/ai/provider-factory";
import { encryptApiKey, hasClearApiKey } from "@/lib/ai/provider-access";

// The instance's providers, created by an admin with their API key (Ollama local without).
const REMOTE_PROVIDER_TYPES: AIProviderType[] = [AIProviderType.OLLAMA_LOCAL, AIProviderType.OLLAMA_CLOUD, AIProviderType.ANTHROPIC, AIProviderType.VOYAGE, AIProviderType.GOOGLE, AIProviderType.DEEPINFRA, AIProviderType.OPENAI_COMPATIBLE];

export class RemoteProvidersInitializer implements AIInitializer {
  name: string = "REMOTE PROVIDERS INIT";
  providers: AIProvider[] = [];

  async initializeProvider(): Promise<void> {
    this.providers = await prisma.aIProvider.findMany({
      where: { type: { in: REMOTE_PROVIDER_TYPES } },
    });

    for (const provider of this.providers) {
      // Added before the API keys were encrypted.
      if (hasClearApiKey(provider.configuration)) {
        const configuration = encryptApiKey(provider.configuration as { apiKey: string });
        await prisma.aIProvider.update({ where: { id: provider.id }, data: { configuration } });
        provider.configuration = configuration;
      }
    }
  }

  async synchronizeModels(): Promise<void> {
    // One unreachable provider (or refused API key) does not keep the others from synchronizing.
    for (const provider of this.providers) {
      try {
        await syncProviderModels(provider, createProviderClient(provider));
      } catch (error) {
        console.log(`Failed to synchronize models of provider "${provider.name}" : ${error}`);
      }
    }
  }
}
