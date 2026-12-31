"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AIProviderSource, AIProviderType, type Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { OllamaCloudProvider } from "@/lib/ai/ollama-cloud/provider";
import { parseOllamaCloudConfig } from "@/lib/ai/ollama-cloud/config";
import { AnthropicProvider } from "@/lib/ai/anthropic/provider";
import { VoyageProvider } from "@/lib/ai/voyage/provider";
import { GoogleProvider } from "@/lib/ai/google/provider";
import { DeepInfraProvider } from "@/lib/ai/deepinfra/provider";
import { OllamaLocalProvider } from "@/lib/ai/ollama-local/provider";
import { isLocalUrl, OpenAICompatibleProvider, parseOpenAICompatibleConfig } from "@/lib/ai/openai-compatible/provider";
import { env } from "@/lib/env";
import { createProviderClient, syncProviderModels } from "@/lib/ai/provider-factory";
import { requireAdmin } from "@/lib/session";
import { encryptApiKey } from "@/lib/ai/provider-access";
import { removeProvider } from "@/lib/ai/provider-removal";
import { userErrorMessage } from "@/lib/ai/chat/error-message";

const NameSchema = z.string().trim().min(1, "Le nom est requis.").max(100, "Nom trop long (100 caractères au plus).");
// Optional: an empty comment is stored as null.
const DescriptionSchema = z.string().trim().max(500, "Commentaire trop long (500 caractères au plus).").optional()
  .transform((description) => description || null);

const ApiKeyProviderSchema = z.object({
  name: NameSchema,
  description: DescriptionSchema,
  // Required, except by Ollama local and the OpenAI-compatible servers.
  apiKey: z.string().trim().default(""),
  // The OpenAI-compatible servers only.
  baseUrl: z.string().trim().optional(),
  defaultModel: z.string().trim().optional().transform((model) => model || undefined),
});

// Ollama local has no key, an OpenAI-compatible server an optional one, but they are created from the same form.
const API_KEY_PROVIDER_TYPES = [AIProviderType.OLLAMA_LOCAL, AIProviderType.OLLAMA_CLOUD, AIProviderType.ANTHROPIC, AIProviderType.VOYAGE, AIProviderType.GOOGLE, AIProviderType.DEEPINFRA, AIProviderType.OPENAI_COMPATIBLE] as const;

export type ApiKeyProviderType = (typeof API_KEY_PROVIDER_TYPES)[number];
export type CreateApiKeyProviderInput = z.input<typeof ApiKeyProviderSchema>;

/**
 * Creates a provider reached with an API key once the key is accepted, then stores its models.
 */
export async function createApiKeyProvider(
  type: ApiKeyProviderType,
  input: CreateApiKeyProviderInput,
): Promise<{ error: string } | undefined> {
  await requireAdmin();
  // A server action takes any value: only the provider types reached with an API key are created here.
  if (!API_KEY_PROVIDER_TYPES.includes(type)) {
    return { error: "Ce type de fournisseur ne peut pas être créé." };
  }

  const parsed = ApiKeyProviderSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues.map((issue) => issue.message).join(" ") };
  }

  const { name, description, baseUrl, ...credentials } = parsed.data;
  const ollamaLocal = type === AIProviderType.OLLAMA_LOCAL;
  const openAICompatible = type === AIProviderType.OPENAI_COMPATIBLE;
  if (ollamaLocal && !env.OLLAMA_URL) {
    return { error: "Ollama local n'est pas disponible sur ce serveur." };
  }
  if (!ollamaLocal && !openAICompatible && !credentials.apiKey) {
    return { error: "La clé API est requise." };
  }
  let configuration: { apiKey?: string; defaultModel?: string; baseUrl?: string } = ollamaLocal
    ? { defaultModel: credentials.defaultModel }
    : credentials;
  if (openAICompatible) {
    try {
      configuration = parseOpenAICompatibleConfig({ ...credentials, baseUrl });
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }
  // An OpenAI-compatible server on this machine or its network: its models are local.
  const local = ollamaLocal || (openAICompatible && isLocalUrl(configuration.baseUrl!));

  try {
    const client = ollamaLocal
      ? new OllamaLocalProvider("", name)
      : openAICompatible
        ? new OpenAICompatibleProvider("", name, parseOpenAICompatibleConfig(configuration))
      : type === AIProviderType.OLLAMA_CLOUD
        ? new OllamaCloudProvider("", name, parseOllamaCloudConfig(credentials))
        : type === AIProviderType.ANTHROPIC
          ? new AnthropicProvider("", name, credentials)
          : type === AIProviderType.VOYAGE
            ? new VoyageProvider("", name, credentials)
            : type === AIProviderType.DEEPINFRA
              ? new DeepInfraProvider("", name, credentials)
              : new GoogleProvider("", name, credentials);
    await client.checkApiKey();
  } catch (error) {
    return { error: error instanceof Error ? userErrorMessage(error, true) : "Impossible de joindre le fournisseur." };
  }

  // The causes shown in the form: a thrown error only reaches it as a generic failure.
  let provider;
  try {
    provider = await prisma.aIProvider.create({
      data: { type, source: local ? AIProviderSource.LOCAL : AIProviderSource.REMOTE, name, description, configuration: encryptApiKey(configuration) },
    });
  } catch (error) {
    // The database error repeats the data sent, the API key included: it stays in the server logs.
    console.error("Provider creation failed:", error);
    return { error: "Création impossible : le fournisseur n'a pas pu être enregistré (détail dans les journaux du serveur)." };
  }

  try {
    await syncProviderModels(provider, createProviderClient(provider));
  } catch (error) {
    console.error("Provider model synchronization failed:", error);
    return { error: `Fournisseur créé, mais ses modèles n'ont pas pu être synchronisés : ${errorMessage(error)}. Réessayez avec « Synchroniser ».` };
  } finally {
    revalidatePath("/admin", "layout");
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? userErrorMessage(error, true) : String(error);
}

/**
 * Lists the models of the provider again, with whether they need usage credits.
 */
export async function synchronizeProviderModels(providerId: string): Promise<{ error: string } | undefined> {
  await requireAdmin();
  const provider = await prisma.aIProvider.findUnique({ where: { id: providerId } });
  if (!provider) {
    return { error: "Fournisseur introuvable." };
  }

  try {
    await syncProviderModels(provider, createProviderClient(provider));
  } catch (error) {
    return { error: error instanceof Error ? userErrorMessage(error, true) : "Synchronisation impossible." };
  }

  revalidatePath("/admin", "layout");
}

/**
 * A disabled provider is no longer offered by the pipeline settings and the chat model selector, and the
 * steps still set on it fail with a message saying so.
 */
export async function setProviderEnabled(providerId: string, enabled: boolean): Promise<void> {
  await requireAdmin();
  await prisma.aIProvider.updateMany({ where: { id: providerId }, data: { enabled } });
  revalidatePath("/", "layout");
}

const ProviderDetailsSchema = z.object({
  name: NameSchema,
  description: DescriptionSchema,
  // Empty: the stored key is kept.
  apiKey: z.string().trim().optional().transform((apiKey) => apiKey || undefined),
  // The OpenAI-compatible servers only; empty: the stored one is kept.
  baseUrl: z.string().trim().optional().transform((baseUrl) => baseUrl || undefined),
});

/**
 * Renames a provider, changes the comment that tells it apart, or replaces its API key once the
 * provider accepts the new one.
 */
export async function updateProviderDetails(
  providerId: string,
  input: z.input<typeof ProviderDetailsSchema>,
): Promise<{ error: string } | undefined> {
  await requireAdmin();
  const parsed = ProviderDetailsSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues.map((issue) => issue.message).join(" ") };
  }

  const provider = await prisma.aIProvider.findUnique({ where: { id: providerId } });
  if (!provider) {
    return { error: "Fournisseur introuvable." };
  }

  const { apiKey, baseUrl, ...details } = parsed.data;
  const stored = provider.configuration as Prisma.JsonObject;
  const newUrl = baseUrl && provider.type === AIProviderType.OPENAI_COMPATIBLE && baseUrl !== stored.baseUrl;
  let next: Prisma.JsonObject | undefined = apiKey ? { ...stored, apiKey } : undefined;
  if (newUrl) {
    try {
      next = { ...(next ?? stored), baseUrl: parseOpenAICompatibleConfig({ baseUrl }).baseUrl };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }

  let configuration: Prisma.InputJsonValue | undefined;
  if (next) {
    try {
      // A key without the "enc:" mark reaches the client as it is.
      await createProviderClient({ ...provider, configuration: next }).checkApiKey();
    } catch (error) {
      return { error: error instanceof Error ? userErrorMessage(error, true) : "Impossible de joindre le fournisseur." };
    }
    configuration = encryptApiKey(next);
  }

  const source = newUrl ? (isLocalUrl(next!.baseUrl as string) ? AIProviderSource.LOCAL : AIProviderSource.REMOTE) : undefined;
  const updated = await prisma.aIProvider.update({ where: { id: provider.id }, data: { ...details, configuration, source } });
  // Another server may serve other models: the ones it no longer lists are removed.
  if (newUrl) {
    try {
      await syncProviderModels(updated, createProviderClient(updated));
    } catch (error) {
      revalidatePath("/", "layout");
      return { error: `Adresse enregistrée, mais les modèles n'ont pas pu être synchronisés : ${errorMessage(error)}.` };
    }
  }
  // Its name shows in the settings, the setup warning and the chat model selector.
  revalidatePath("/", "layout");
}

/** Deletes a provider with its models; the pipeline steps on it are to be chosen again. */
export async function deleteProvider(providerId: string): Promise<{ error: string } | undefined> {
  await requireAdmin();
  if (!(await removeProvider(providerId))) {
    return { error: "Fournisseur introuvable." };
  }
  revalidatePath("/", "layout");
}
