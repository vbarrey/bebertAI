import { Capability } from "@prisma/client";
import { AIModelInfo, ChatRequestInput, ChatChunk, MessageFile } from "../types";
import { pdfFilesAsText } from "@/lib/rag/context";
import type { ToolCall, ToolChatRequest } from "../tools";
import { OllamaModel, OllamaChatRequest, OllamaChatChunk, OllamaToolCall } from "./types";

export function toAppModel(ollamaModel: OllamaModel): AIModelInfo {
    return {
        name: ollamaModel.name,
        displayName: ollamaModel.model,
        family: ollamaModel.details.family,
        parameterSize: ollamaModel.details.parameter_size,
        sizeBytes: ollamaModel.size,
        capabilities: toAppCapabilities(ollamaModel.capabilities),
    }
}

// Ollama has no reranking capability; the others ("thinking"...) are no app capability.
const OLLAMA_CAPABILITIES: Record<string, Capability> = {
    completion: Capability.GENERATION,
    embedding: Capability.EMBEDDING,
    tools: Capability.TOOLS,
    vision: Capability.VISION,
};

export function toAppCapabilities(ollamaCapabilities: string[] = []): Capability[] {
    return ollamaCapabilities.flatMap((capability) => OLLAMA_CAPABILITIES[capability] ?? []);
}

/** Images in `images`, PDF as text after the content. */
function withFiles<T extends { content: string }>(message: T, files: MessageFile[] | undefined): T & { images?: string[] } {
    if (!files?.length) return message;
    const images = files.flatMap((file) => (file.type === "image" ? [file.data] : []));
    return { ...message, content: message.content + pdfFilesAsText(files), ...(images.length ? { images } : {}) };
}

export async function toOlllamaChatRequest(appChatRequest: ChatRequestInput): Promise<OllamaChatRequest> {
    return {
        messages: appChatRequest.messages.map(({ role, content, files }) => withFiles({ role, content }, files)),
        model: appChatRequest.modelName,
        think: appChatRequest.think,
        keep_alive: appChatRequest.keepAlive,
        format: appChatRequest.format,
        options: {
            temperature: appChatRequest.temperature,
            num_predict: appChatRequest.maxTokens,
            num_ctx: appChatRequest.contextLength,
            repeat_penalty: appChatRequest.repeatPenalty,
        },
    };
}

export function toAppChatChunk(ollamaChatChunk: OllamaChatChunk): ChatChunk {
    return ollamaChatChunk.message;
}

// toolChoice "none": no tools sent, the model can only answer in text.
export function toOllamaToolRequest(input: ToolChatRequest): OllamaChatRequest {
    // A tool result names the function called: Ollama matches them by name.
    const callNames = new Map<string, string>();
    const messages = input.messages.flatMap((message): OllamaChatRequest["messages"] => {
        switch (message.role) {
            case "tool":
                return message.results.map((result) => withFiles({
                    role: "tool",
                    content: result.content,
                    tool_name: callNames.get(result.callId) ?? "",
                }, result.files));
            case "assistant":
                message.toolCalls?.forEach((call) => callNames.set(call.id, call.name));
                return [{
                    role: "assistant",
                    content: message.content,
                    ...(typeof message.providerData === "string" ? { thinking: message.providerData } : {}),
                    ...(message.toolCalls?.length
                        ? { tool_calls: message.toolCalls.map((call) => ({ function: { name: call.name, arguments: call.input } })) }
                        : {}),
                }];
            default:
                return [withFiles({ role: message.role, content: message.content }, message.files)];
        }
    });

    return {
        model: input.modelName,
        messages,
        think: input.think,
        ...(input.toolChoice === "none"
            ? {}
            : {
                tools: input.tools.map((tool) => ({
                    type: "function" as const,
                    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
                })),
            }),
        options: { temperature: input.temperature, num_predict: input.maxTokens },
    };
}

export function toToolCall(call: OllamaToolCall): ToolCall {
    return { id: call.id || crypto.randomUUID(), name: call.function.name, input: call.function.arguments ?? {} };
}
