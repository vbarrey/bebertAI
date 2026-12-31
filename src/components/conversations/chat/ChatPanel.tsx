import { ChatMessage } from "@/types/chat";
import { getChatModelOptions } from "@/lib/queries/chat-models";
import { Chat } from "./Chat";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { prisma } from "@/lib/prisma";
import { documentScopeWhere, getConversationScope } from "@/lib/rag/retrieval/document-scope";

type ChatPanelProps = {
  conversationId: string;
  title: string | null;
  messages: ChatMessage[];
  model: { providerId: string; name: string } | null;
  inProject: boolean;
};

export async function ChatPanel({ conversationId, title, messages, model, inProject }: ChatPanelProps) {
  const [providersModels, pipelineConfig, scope] = await Promise.all([
    getChatModelOptions(),
    getPipelineConfig(),
    getConversationScope(conversationId),
  ]);
  // In the documents the conversation searches.
  const indexedDocuments = scope
    ? await prisma.document.count({ where: { AND: [documentScopeWhere(scope), { indexingStatus: "PROCESSED" }] } })
    : 0;
  // A model disabled since the conversation started is no longer offered: the default answers, as the engine does.
  const offered = model && providersModels.some((provider) =>
    provider.id === model.providerId && provider.models.some((option) => option.name === model.name));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Chat
        conversationId={conversationId}
        title={title}
        messages={messages}
        providersModels={providersModels}
        hasIndexedDocuments={indexedDocuments > 0}
        inProject={inProject}
        initialModel={offered
          ? { providerId: model.providerId, modelName: model.name }
          : pipelineConfig.parameters.generation}
      />
    </div>
  );
}
