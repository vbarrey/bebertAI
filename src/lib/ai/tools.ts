// Tool calling shared by the providers (lot G) and the agent loop (lot H). Keep it free of server imports.
import type { ChatRequestInput, MessageFile } from "./types";
import type { AIProviderClient } from "./provider";

/** A tool offered to the model; `inputSchema` is a JSON Schema object (type "object"). */
export type ToolDefinition = { name: string; description: string; inputSchema: Record<string, unknown> };

/** A call asked by the model, normalized across providers; `id` is the provider's own (generated when it has none). */
export type ToolCall = { id: string; name: string; input: Record<string, unknown> };

/** What the app answers to a call; `isError` tells the model the call failed (bad input, unknown document). */
/** `files`: what voir_fichier shows the model besides the text. */
export type ToolResult = { callId: string; content: string; isError?: boolean; files?: MessageFile[] };

export type ToolMessage =
  | { role: "system" | "user"; content: string; files?: MessageFile[] }
  | {
      role: "assistant";
      content: string;
      toolCalls?: ToolCall[];
      /** Opaque data the provider produced with the calls (thinking...): send it back intact with the next round. */
      providerData?: unknown;
    }
  | { role: "tool"; results: ToolResult[] };

export type ToolChatRequest = Omit<ChatRequestInput, "messages" | "format"> & {
  messages: ToolMessage[];
  tools: ToolDefinition[];
  // "none": the model must answer in text (last round once the cap is reached).
  toolChoice?: "auto" | "none";
};

export type ToolChatEvent =
  // Answer text, streamed as it comes.
  | { type: "text"; text: string }
  // The complete calls of the turn, sent once when the turn ends with calls. `providerData` is opaque, produced and
  // read back as is by the provider: put it intact on the assistant message of these calls in the next round.
  | { type: "tool_calls"; calls: ToolCall[]; providerData?: unknown }
  | { type: "done"; stopReason: "end" | "tool_calls" | "max_tokens" };

export interface ToolCallingClient {
  chatWithTools(input: ToolChatRequest): AsyncGenerator<ToolChatEvent>;
}

/** Thrown by chatWithTools when the provider refuses tools for this model: the caller falls back to the classic RAG. */
export class ToolsUnsupportedError extends Error {}

export function supportsToolCalling(client: AIProviderClient): client is AIProviderClient & ToolCallingClient {
  return typeof (client as Partial<ToolCallingClient>).chatWithTools === "function";
}

export type RerankRequest = { model: string; query: string; documents: string[]; topN?: number };
/** Best first; `index` points into `documents`. */
export type RerankResult = { index: number; score: number }[];

export interface RerankingClient {
  rerank(input: RerankRequest): Promise<RerankResult>;
}

export function supportsReranking(client: AIProviderClient): client is AIProviderClient & RerankingClient {
  return typeof (client as Partial<RerankingClient>).rerank === "function";
}

// format: JSON schema the answer must follow.
export type DescribeImageRequest = { model: string; image: Buffer; mimeType: "image/jpeg" | "image/png"; prompt: string; maxTokens: number; format?: Record<string, unknown>; temperature?: number; contextLength?: number; keepAlive?: string; signal?: AbortSignal };

/** `truncated`: the answer reached maxTokens. */
export type ImageDescription = { text: string; truncated: boolean };

export interface VisionClient {
  /** The model's answer to the prompt about the image. */
  describeImage(input: DescribeImageRequest): Promise<ImageDescription>;
}

export function supportsVision(client: AIProviderClient): client is AIProviderClient & VisionClient {
  return typeof (client as Partial<VisionClient>).describeImage === "function";
}
