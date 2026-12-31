// BebertAI types
import { AIModelInfo, ChatChunk, ChatRequestInput, Embedding, EmbedRequest } from "../types";
import { AIProviderClient } from "../provider";
import { DescribeImageRequest, ImageDescription, ToolCall, ToolCallingClient, ToolChatEvent, ToolChatRequest, ToolsUnsupportedError, VisionClient } from "../tools";

// Ollama types
import { toAppModel, toOlllamaChatRequest, toAppChatChunk, toOllamaToolRequest, toToolCall } from "./transform";
import { OllamaError, OllamaRequestError } from "./errors";

import { OllamaCloudClient } from "./client";
import { OllamaCloudConfiguration, parseOllamaCloudConfig } from "./config";

export class OllamaCloudProvider implements AIProviderClient, ToolCallingClient, VisionClient {
  id: string;
  name: string;
  client: OllamaCloudClient;

  constructor(id: string, name: string, config: OllamaCloudConfiguration) {
    this.id = id;
    this.name = name ?? "OLLAMA CLOUD";
    this.client = new OllamaCloudClient(config);
  }

  async models(): Promise<AIModelInfo[]> {
    const models = await this.client.models();
    return models.map(toAppModel);
  }


  async *chat(appInput: ChatRequestInput): AsyncGenerator<ChatChunk> {
    const input = await toOlllamaChatRequest(appInput);
    for await (const ollamaChunk of this.client.chat(input, appInput.signal)) {
      yield toAppChatChunk(ollamaChunk);
    }
  }

  async *chatWithTools(input: ToolChatRequest): AsyncGenerator<ToolChatEvent> {
    const calls: ToolCall[] = [];
    let hasText = false;
    // Thinking models (gpt-oss) get their thinking back with the tool results.
    let thinking = "";
    let doneReason: string | undefined;
    try {
      for await (const chunk of this.client.chatStream(toOllamaToolRequest(input))) {
        if (chunk.message.content) {
          hasText = true;
          yield { type: "text", text: chunk.message.content };
        }
        thinking += chunk.message.thinking ?? "";
        calls.push(...(chunk.message.tool_calls ?? []).map(toToolCall));
        if (chunk.done) doneReason = chunk.done_reason;
      }
    } catch (error) {
      // "registry.ollama.ai/library/gemma3:4b does not support tools"
      if (error instanceof OllamaRequestError && error.status === 400 && /does not support tools/i.test(error.detail)) {
        throw new ToolsUnsupportedError(`Le modèle ${input.modelName} ne sait pas appeler d'outils.`, { cause: error });
      }
      throw error;
    }

    if (calls.length) {
      yield { type: "tool_calls", calls, ...(thinking ? { providerData: thinking } : {}) };
      yield { type: "done", stopReason: "tool_calls" };
    } else if (doneReason === "length") {
      yield { type: "done", stopReason: "max_tokens" };
    } else if (!hasText) {
      throw new OllamaError(`Réponse vide du modèle (done_reason: ${doneReason}).`);
    } else {
      yield { type: "done", stopReason: "end" };
    }
  }

  // Ollama refuses the image with a 400 when the model has no vision.
  async describeImage(input: DescribeImageRequest): Promise<ImageDescription> {
    let text = "";
    let truncated = false;
    for await (const chunk of this.client.chatStream({
      model: input.model,
      messages: [{ role: "user", content: input.prompt, images: [input.image.toString("base64")] }],
      format: input.format,
      think: false,
      keep_alive: input.keepAlive,
      options: { num_predict: input.maxTokens, temperature: input.temperature, num_ctx: input.contextLength },
    }, input.signal)) {
      text += chunk.message.content;
      truncated ||= chunk.done && chunk.done_reason === "length";
    }
    return { text, truncated };
  }

  async checkApiKey(): Promise<void> {
    return this.client.checkApiKey();
  }

  async requiresCredits(modelName: string): Promise<boolean | undefined> {
    return this.client.requiresCredits(modelName);
  }

  async updateConfig(config: unknown): Promise<void> {
    this.client = new OllamaCloudClient(parseOllamaCloudConfig(config));
  }

  // Ollama Cloud has no embedding model (none listed by /api/tags).
  async embed(input: EmbedRequest): Promise<Embedding[]> {
    throw new OllamaError(`Ollama Cloud ne propose pas de modèle d'embedding (${input.model}). L'administrateur doit choisir Voyage AI ou Google Gemini pour l'embedding (Administration > Pipeline).`);
  }
}
