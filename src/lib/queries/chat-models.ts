import { cache } from "react";
import type { AIProviderType, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

// What the chat selector sends to every user's browser: never a provider's configuration, not even a masked key.
// acceptsImages, acceptsDocuments: the VISION and DOCUMENTS capabilities, for the chat attachments.
export type ChatModelOption = {
  id: string; name: string; displayName: string | null; description: string | null; favorite: boolean;
  acceptsImages: boolean; acceptsDocuments: boolean;
};
export type ChatProviderOption = { id: string; name: string; type: AIProviderType; models: ChatModelOption[] };

// The models a conversation can answer with: enabled, able to answer, on an enabled provider.
const CHAT_MODEL = { enabled: true, capabilities: { some: { name: "GENERATION" } }, provider: { enabled: true } } satisfies Prisma.AIModelWhereInput;

export const getChatModelOptions = cache(async (): Promise<ChatProviderOption[]> =>
  (await prisma.aIProvider.findMany({
    where: { enabled: true, models: { some: CHAT_MODEL } },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      type: true,
      models: {
        where: CHAT_MODEL,
        orderBy: [{ favorite: "desc" }, { name: "asc" }],
        select: {
          id: true, name: true, displayName: true, description: true, favorite: true,
          capabilities: { where: { name: { in: ["VISION", "DOCUMENTS"] } }, select: { name: true } },
        },
      },
    },
  })).map(({ models, ...provider }) => ({
    ...provider,
    models: models.map(({ capabilities, ...model }) => ({
      ...model,
      acceptsImages: capabilities.some(({ name }) => name === "VISION"),
      acceptsDocuments: capabilities.some(({ name }) => name === "DOCUMENTS"),
    })),
  })));

export async function isChatModel(modelId: string): Promise<boolean> {
  return (await prisma.aIModel.count({ where: { id: modelId, ...CHAT_MODEL } })) > 0;
}

/** The conversation's model while the chat still offers it; null when it has none or it was disabled since. */
export async function getConversationChatModel(conversationId: string) {
  return prisma.aIModel.findFirst({
    where: { ...CHAT_MODEL, conversations: { some: { id: conversationId } } },
    select: { providerId: true, name: true },
  });
}
