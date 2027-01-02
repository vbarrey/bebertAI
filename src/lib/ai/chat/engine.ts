import type { MessageAttachment, Message as PrismaMessage } from "@prisma/client";
import { ChatStreamEvent, Message, type TokenUsage } from "../types";
import { messageRoleToString } from "@/lib/utils";
import { buildRagContext, withRagContext } from "@/lib/rag/context";
import { stripCitations } from "./citations";
import { modelHasCapability } from "./model-capabilities";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { getPipelineProvider } from "@/lib/pipeline/config";
import { DEFAULT_SYSTEM_PROMPT } from "@/lib/pipeline/default";
import type { PipelineParameters } from "@/lib/pipeline/parameters";
import { getConversationChatModel } from "@/lib/queries/chat-models";
import { getSearchableDocuments } from "@/lib/rag/retrieval/document-scope";
import { rewriterInput, standaloneQuery } from "@/lib/rag/retrieval/query-rewriter";
import { searchDocuments } from "@/lib/rag/retrieval/search";
import { supportsToolCalling } from "@/lib/ai/tools";
import { runAgentLoop, withClassicFallback } from "@/lib/ai/agent/loop";
import { agentMessages, ANSWER_STYLE, BLOCK_INSTRUCTIONS } from "@/lib/ai/agent/prompt";
import { runTool, SourceRegistry } from "@/lib/ai/agent/tools";
import type { ToolCall } from "@/lib/ai/tools";
import { withAttachments } from "@/lib/attachments/attachments";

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
  evaluation,
}: {
  conversationId: string;
  // The owner of the conversation: their collection.
  userId: string;
  message: string;
  // Conversation messages, the last one being the user message to answer.
  history: (PrismaMessage & { attachments: MessageAttachment[] })[];
  // The evaluation (src/lib/evaluation/run.ts): the pipeline to answer with instead of the saved one, the registry its
  // excerpts are read from afterwards, each tool call of the agent, and the tokens of each generation request.
  evaluation?: { parameters: PipelineParameters; sources: SourceRegistry; onToolCall: (call: ToolCall) => void; onUsage: (usage: TokenUsage) => void };
}): AsyncGenerator<ChatStreamEvent> {
  yield { type: "step", step: { key: "ANALYZING" } };

  const { parameters } = evaluation ?? await getPipelineConfig();
  const { generation, agent } = parameters;

  const { generationModel, smallModel: translationModel } = await getConversationModels(conversationId, parameters);

  const [generationProvider, documents] = await Promise.all([
    getPipelineProvider(generationModel, "génération"),
    // Its project documents, or the library outside any project: its owner's only.
    getSearchableDocuments(conversationId),
  ]);
  const toolCalling = agent.enabled && supportsToolCalling(generationProvider) && await modelHasCapability(generationModel, "TOOLS")
    ? generationProvider
    : null;

  yield { type: "step", step: { key: "RETRIEVING" } };

  // A follow-up is searched with what it refers to: "quel est le rapport avec les chars ?" alone finds test reports.
  const conversation = history.map((msg) => ({ role: messageRoleToString(msg.role), content: msg.content }));
  const query = rewriterInput(conversation)
    ? await getPipelineProvider(translationModel, "reformulation")
        .then((provider) => standaloneQuery(provider, translationModel.modelName, conversation))
        .catch(() => message)
    : message;

  const excerpts = await searchDocuments({ query, documents, userId, parameters, translationModel });

  // One per answer, numbering the first pass then the agent's excerpts: the "[n]" of the answer point into it.
  const sources = evaluation?.sources ?? new SourceRegistry();
  const firstPass = sources.add(excerpts);

  // Sent before the answer: its "[n]" link to them as it streams (only the cited ones are listed).
  if (excerpts.length > 0) {
    yield { type: "sources", sources: sources.sources() };
  }

  yield { type: "step", step: { key: "BUILDING_CONTEXT" } };

  const ragContext = buildRagContext(firstPass);
  const systemPrompt = generation.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT;
  // The files of the question go with it, those of the earlier messages as a trace.
  const messages: Message[] = await Promise.all(history.map((msg, index) => {
    const role = messageRoleToString(msg.role);
    const content = role === "assistant" ? stripCitations(msg.content) : msg.content;
    return withAttachments({ role, content }, msg.attachments, index === history.length - 1);
  }));
  const settings = {
    modelName: generationModel.modelName,
    temperature: generation.temperature,
    maxTokens: generation.maxTokens,
    think: generation.think,
    ...(evaluation && { onUsage: evaluation.onUsage }),
  };

  // Covers the prompt reading and, when enabled, the model thinking: until the first token.
  yield { type: "step", step: { key: "THINKING" } };

  const question = messages.at(-1);
  async function* classic(): AsyncGenerator<ChatStreamEvent> {
    for await (const chunk of generationProvider.chat({
      ...settings,
      messages: [
        { role: "system", content: `${systemPrompt}\n\n${ANSWER_STYLE}\n${BLOCK_INSTRUCTIONS}` },
        ...messages.slice(0, -1),
        // The documentary context goes in the question it was retrieved for, as data, not as a system message.
        ...(question ? [{ ...question, content: withRagContext(question.content, ragContext) }] : []),
      ],
    })) {
      yield { type: "content", content: chunk.content };
    }
  }

  if (!toolCalling) {
    yield* classic();
    return;
  }

  yield* withClassicFallback(runAgentLoop({
    client: toolCalling,
    request: { ...settings, messages: agentMessages({ systemPrompt, history: messages, ragContext: buildRagContext(firstPass, { agent: true }) }) },
    context: {
      conversationId, userId, parameters, translationModel,
      // For view_file, when the conversation has files.
      ...(history.some((msg) => msg.attachments.length > 0) && {
        accepts: {
          images: await modelHasCapability(generationModel, "VISION"),
          documents: await modelHasCapability(generationModel, "DOCUMENTS"),
        },
      }),
    },
    sources,
    maxToolRounds: agent.maxToolRounds,
    ...(evaluation && {
      execute: (call: ToolCall, context: Parameters<typeof runTool>[1], registry: SourceRegistry) => {
        evaluation.onToolCall(call);
        return runTool(call, context, registry);
      },
    }),
  }), classic);
}
