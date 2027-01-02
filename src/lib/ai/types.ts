import type { Capability } from "@prisma/client";
import type { ChatStep } from "./chat/steps";
import type { ChatAttachment } from "@/types/chat";

export interface AIModelInfo {
  name: string;
  displayName?: string;

  family?: string;
  parameterSize?: string;
  sizeBytes?: bigint | number;
  // What the provider says the model can do; added to the capabilities set by hand at each synchronization.
  capabilities?: Capability[];
  // Known from the provider itself (paid API, local runtime); a provider checking it per model uses requiresCredits().
  requiresCredits?: boolean;
}

/** A file given to the model with a message or a tool result, its data in base64. */
export type MessageFile =
  | { type: "image"; mimeType: "image/png" | "image/jpeg"; data: string }
  // Anthropic reads the PDF itself; the other providers get its text, framed (pdfFilesAsText).
  | { type: "pdf"; name: string; data: string; text: string; pages: number };

export interface Message {
    role: "system" | "user" | "assistant";
    content: string;
    // User messages only: the files joined to the question being answered.
    files?: MessageFile[];
}

/** The tokens a request was billed for (Anthropic): a cached prefix is written once, then read at a fraction. */
export type TokenUsage = { input: number; cacheWrite: number; cacheRead: number; output: number };

export interface ChatRequestInput {
  modelName: string;
  // Told the tokens of each request once it ends (Anthropic only): the evaluation counts its cost.
  onUsage?: (usage: TokenUsage) => void;
  messages: Message[];
  temperature?: number;
  maxTokens?: number;
  think?: boolean;
  // JSON schema the answer must follow.
  format?: Record<string, unknown>;
  // Ollama's context window (num_ctx): a local model with its default one may fill the GPU on its own.
  contextLength?: number;
  // Ollama only: above 1, tokens the answer already holds are less likely (repeat_penalty).
  repeatPenalty?: number;
  // Ollama only: how long the model stays loaded after the request (keep_alive, "10m").
  keepAlive?: string;
  // Cancels the request (Ollama, Anthropic).
  signal?: AbortSignal;
}

export interface ChatChunk {
  role: "system" | "user" | "assistant";
  content: string;
}

// One NDJSON line of /api/chat: progress steps until the answer starts, then its content.
export type ChatStreamEvent =
  // First, when the question has files: as saved (docs/chat-attachments.md).
  | { type: "attachments"; attachments: ChatAttachment[] }
  | { type: "step"; step: ChatStep }
  // Cumulative: each one replaces the previous list.
  | { type: "sources"; sources: ChatSource[] }
  | { type: "content"; content: string }
  // Drops the text of this turn so far: the model went on with tool calls.
  | { type: "content_reset" }
  // The answer failed: why, in words for the user.
  | { type: "error"; message: string };

// A document excerpt given to the model, in the order of the "Extrait N" it was given as.
export type ChatSource = {
  documentId: string;
  documentName: string;
  // Best matching chunk of the excerpt, to open the document at its bounding box later.
  chunkId: string;
  pageNumber: number | null;
  // The start of the excerpt text, shown on the source; missing on the answers saved before it.
  preview?: string;
};

export type GenerateAssistantResponseInput = {
    providerId: string;
    conversationId: string;
    chatInput: ChatRequestInput
}

export type EmbedRequest = {
  model: string;
  input: string[];
  // Tokens reserved per request; the model default when unset.
  contextLength?: number;
  // Runs the model on the CPU, leaving the VRAM to the chat model.
  cpuOnly?: boolean;
  // Models embedding a query and a document differently (Voyage); ignored by Ollama.
  inputType?: "query" | "document";
}

export type Embedding = number[];

export type ChunkEmbedding = {
  chunkId: string;
  documentId: string;
  embedding: number[];
};