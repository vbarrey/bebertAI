import type { Message as PrismaMessage } from "@prisma/client";
import { ChatStreamEvent, Message } from "../types";
import { messageRoleToString } from "@/lib/utils";
import { buildRagContext, withRagContext } from "@/lib/rag/context";
import { stripCitations } from "./citations";
import { modelHasCapability } from "./model-capabilities";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { getPipelineProvider } from "@/lib/pipeline/config";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/pipeline/default";
import type { PipelineParameters } from "@/lib/pipeline/parameters";
import { getConversationChatModel } from "@/lib/queries/chat-models";
import { getSearchableDocumentIds } from "@/lib/rag/retrieval/document-scope";
import { searchDocuments } from "@/lib/rag/retrieval/search";
import { supportsToolCalling, ToolsUnsupportedError } from "@/lib/ai/tools";
import { runAgentLoop } from "@/lib/ai/agent/loop";
import { agentMessages } from "@/lib/ai/agent/prompt";
import { SourceRegistry } from "@/lib/ai/agent/tools";

type PipelineModel = { providerId: string; modelName: string };

/**
 * The model answering the conversation, and the small model of its side tasks (query translation, title).
 */
export async function getConversationModels(
  conversationId: string,
  { generation, retrieval }: Pick<PipelineParameters, "generation" | "retrieval">,
): Promise<{ generationModel: PipelineModel; smallModel: PipelineModel }> {
  // The conversation keeps the model it was started with; the pipeline model is the default, and takes over once an
  // admin disables the conversation's model or its provider.
  const conversationModel = await getConversationChatModel(conversationId);
  const generationModel = conversationModel
    ? { providerId: conversationModel.providerId, modelName: conversationModel.name }
    : { providerId: generation.providerId, modelName: generation.modelName };

  const { translation } = retrieval.hybrid;
  // No translation model set: the model answering the conversation, already loaded.
  const smallModel = translation.providerId && translation.modelName
    ? { providerId: translation.providerId, modelName: translation.modelName }
    : generationModel;

  return { generationModel, smallModel };
}

/**
 * Generates an assistant response for a given conversation and message: the hybrid search first, then one
 * generation, or the agent loop when the admin enabled it and the model calls tools.
 * Should never call prisma but prepare the context for the assistant to answer.
 */
export async function* generateAssistantResponse({
  conversationId,
  userId,
  message,
  history,
}: {
  conversationId: string;
  // The owner of the conversation: their collection.
  userId: string;
  message: string;
  // Conversation messages, the last one being the user message to answer.
  history: PrismaMessage[];
}): AsyncGenerator<ChatStreamEvent> {
  yield { type: "step", step: { key: "ANALYZING" } };

  const { parameters } = await getPipelineConfig();
  const { generation, agent } = parameters;

  const { generationModel, smallModel: translationModel } = await getConversationModels(conversationId, parameters);

  const [generationProvider, documentIds] = await Promise.all([
    getPipelineProvider(generationModel, "génération"),
    // Its project documents, or the library outside any project: its owner's only.
    getSearchableDocumentIds(conversationId),
  ]);
  const toolCalling = agent.enabled && supportsToolCalling(generationProvider) && await modelHasCapability(generationModel, "TOOLS")
    ? generationProvider
    : null;

  yield { type: "step", step: { key: "RETRIEVING" } };

  const excerpts = await searchDocuments({ query: message, documentIds, userId, parameters, translationModel });

  // One per answer, numbering the first pass then the agent's excerpts: the "[n]" of the answer point into it.
  const sources = new SourceRegistry();
  const firstPass = sources.add(excerpts);

  // Sent before the answer so the sources show up while the model is still thinking.
  if (excerpts.length > 0) {
    yield { type: "sources", sources: sources.sources() };
  }

  yield { type: "step", step: { key: "BUILDING_CONTEXT" } };

  const ragContext = buildRagContext(firstPass);
  const systemPrompt = generation.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT;
  const messages: Message[] = history.map((msg) => {
    const role = messageRoleToString(msg.role);
    return { role, content: role === "assistant" ? stripCitations(msg.content) : msg.content };
  });
  const settings = {
    modelName: generationModel.modelName,
    temperature: generation.temperature,
    maxTokens: generation.maxTokens,
    think: generation.think,
  };

  // Covers the prompt reading and, when enabled, the model thinking: until the first token.
  yield { type: "step", step: { key: "THINKING" } };

  if (toolCalling) {
    let started = false;
    try {
      for await (const event of runAgentLoop({
        client: toolCalling,
        request: { ...settings, messages: agentMessages({ systemPrompt, history: messages, ragContext: buildRagContext(firstPass, { agent: true }) }) },
        context: { conversationId, userId, parameters, translationModel },
        sources,
        maxToolRounds: agent.maxToolRounds,
      })) {
        started = true;
        yield event;
      }
      return;
    } catch (error) {
      // Refused at the first call: the classic answer, with the same context.
      if (!(error instanceof ToolsUnsupportedError) || started) throw error;
      console.warn(`Model ${generationModel.modelName} refused tools, classic answer instead:`, error.message);
    }
  }

  const question = messages.at(-1);
  for await (const chunk of generationProvider.chat({
    ...settings,
    messages: [
      { role: "system", content: systemPrompt },
      ...messages.slice(0, -1),
      // The documentary context goes in the question it was retrieved for, as data, not as a system message.
      ...(question ? [{ ...question, content: withRagContext(question.content, ragContext) }] : []),
    ],
  })) {
    yield { type: "content", content: chunk.content };
  }
}
