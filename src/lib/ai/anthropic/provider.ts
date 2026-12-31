import Anthropic from "@anthropic-ai/sdk";

// BebertAI types
import { AIModelInfo, ChatChunk, ChatRequestInput, Embedding } from "../types";
import { AIProviderClient } from "../provider";
import { ProviderError } from "../errors";
import { DescribeImageRequest, ImageDescription, ToolCall, ToolCallingClient, ToolChatEvent, ToolChatRequest, VisionClient } from "../tools";

import { AnthropicConfiguration, parseAnthropicConfig } from "./config";
import { toAnthropicChatRequest, toAnthropicToolRequest, toAnthropicVisionRequest, toAppModel } from "./transform";

export class AnthropicError extends ProviderError {
  constructor(message: string, options?: ErrorOptions) {
    super(`[ANTHROPIC] ${message}`, options);
    this.name = "AnthropicError";
  }
}

export class AnthropicProvider implements AIProviderClient, ToolCallingClient, VisionClient {
  id: string;
  name: string;
  client: Anthropic;

  constructor(id: string, name: string, config: AnthropicConfiguration) {
    this.id = id;
    this.name = name ?? "ANTHROPIC";
    this.client = new Anthropic({ apiKey: config.apiKey });
  }

  // Needs the API key, unlike Ollama Cloud: it also checks the key.
  async models(): Promise<AIModelInfo[]> {
    const models: AIModelInfo[] = [];
    try {
      for await (const model of this.client.models.list()) {
        models.push(toAppModel(model));
      }
    } catch (error) {
      throw toAnthropicError(error);
    }
    return models;
  }


  async *chat(appInput: ChatRequestInput): AsyncGenerator<ChatChunk> {
    const stream = this.client.messages.stream(toAnthropicChatRequest(appInput), { signal: appInput.signal });

    let hasContent = false;
    try {
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          hasContent = true;
          yield { role: "assistant", content: event.delta.text };
        }
      }
    } catch (error) {
      throw toAnthropicError(error);
    }

    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") {
      throw new AnthropicError(
        `Le modèle a refusé de répondre${message.stop_details?.explanation ? ` : ${message.stop_details.explanation}` : "."}`,
      );
    }
    if (!hasContent) {
      throw new AnthropicError(
        message.stop_reason === "max_tokens"
          ? `Réponse vide : la limite de ${message.usage.output_tokens} tokens a été atteinte avant la réponse (réflexion du modèle ?). L'administrateur doit augmenter le nombre maximal de tokens (Administration > Pipeline).`
          : `Réponse vide du modèle (stop_reason: ${message.stop_reason}).`,
      );
    }
  }

  async *chatWithTools(input: ToolChatRequest): AsyncGenerator<ToolChatEvent> {
    const stream = this.client.messages.stream(toAnthropicToolRequest(input));

    try {
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield { type: "text", text: event.delta.text };
        }
      }
    } catch (error) {
      throw toAnthropicError(error);
    }

    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") {
      throw new AnthropicError(
        `Le modèle a refusé de répondre${message.stop_details?.explanation ? ` : ${message.stop_details.explanation}` : "."}`,
      );
    }
    if (message.stop_reason === "max_tokens") {
      yield { type: "done", stopReason: "max_tokens" };
      return;
    }

    const calls: ToolCall[] = message.content.flatMap((block) =>
      block.type === "tool_use" ? [{ id: block.id, name: block.name, input: block.input as Record<string, unknown> }] : [],
    );
    if (!calls.length) {
      yield { type: "done", stopReason: "end" };
      return;
    }
    // The whole turn, thinking blocks included, replayed unchanged with the tool results.
    yield { type: "tool_calls", calls, providerData: message.content };
    yield { type: "done", stopReason: "tool_calls" };
  }

  async describeImage(input: DescribeImageRequest): Promise<ImageDescription> {
    let message: Anthropic.Message;
    try {
      message = await this.client.messages.stream(toAnthropicVisionRequest(input), { signal: input.signal }).finalMessage();
    } catch (error) {
      throw toAnthropicError(error);
    }
    if (message.stop_reason === "refusal") {
      throw new AnthropicError(
        `Le modèle a refusé de lire l'image${message.stop_details?.explanation ? ` : ${message.stop_details.explanation}` : "."}`,
      );
    }
    return {
      text: message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(""),
      truncated: message.stop_reason === "max_tokens",
    };
  }

  async checkApiKey(): Promise<void> {
    await this.models();
  }

  async updateConfig(config: unknown): Promise<void> {
    this.client = new Anthropic({ apiKey: parseAnthropicConfig(config).apiKey });
  }

  async embed(): Promise<Embedding[]> {
    throw new AnthropicError("Anthropic ne propose pas d'API d'embedding. L'administrateur doit choisir Voyage AI ou Google Gemini pour l'embedding (Administration > Pipeline).");
  }
}

function toAnthropicError(error: unknown): unknown {
  if (error instanceof Anthropic.AuthenticationError) {
    return new AnthropicError("Clé API Anthropic refusée.", { cause: error });
  }
  if (error instanceof Anthropic.APIError && error.type === "billing_error") {
    return new AnthropicError("Crédits Anthropic insuffisants : ajoutez des crédits sur platform.claude.com.", { cause: error });
  }
  if (error instanceof Anthropic.APIError) {
    return new AnthropicError(`${error.status ?? ""} ${error.message}`.trim(), { cause: error });
  }
  return error;
}
