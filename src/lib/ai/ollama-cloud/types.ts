export interface OllamaModel {
  name: string;
  model: string;
  modified_at: string;
  size: number;

  digest: string;
  details: {
    format: string;
    family: string;
    families: string[];
    parameter_size: string;
    quantization_level: string;
  };
  // "completion", "embedding", "tools", "thinking"...
  capabilities?: string[];
}

// Arguments as an object, not a JSON string; no id on older Ollama versions.
export interface OllamaToolCall {
  id?: string;
  function: { index?: number; name: string; arguments: Record<string, unknown> };
}

export interface OllamaChatRequest {
  model: string;
  messages: {
    role: string;
    content: string;
    tool_calls?: OllamaToolCall[];
    // The thinking of an assistant turn that called tools, sent back with the results.
    thinking?: string;
    // Answer of a "tool" message: the name of the function called.
    tool_name?: string;
    // Base64 images read by the vision models.
    images?: string[];
  }[];
  tools?: { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }[];
  // Ignored by models that cannot disable thinking (gpt-oss); true is refused by models without thinking.
  think?: boolean;
  // How long Ollama keeps the model loaded after the request ("10m"); 5 minutes by default.
  keep_alive?: string;
  // JSON schema: Ollama constrains the answer to it (structured outputs).
  format?: Record<string, unknown>;
  options?: {
    temperature?: number;
    num_predict?: number;
    num_ctx?: number;
    repeat_penalty?: number;
  };
}

export interface OllamaChatResponse {
  model: string;
  created_at: string;
  message: {
    role: string;
    content: string;
    thinking?: string;
    tool_calls?: OllamaToolCall[];
    images: string[];
  };
  done: boolean;

  done_reason: string;
  total_duration: number;
  load_duration: number;
  prompt_eval_count: number;
  prompt_eval_duration: number;
  eval_count: number;
  eval_duration: number;
  logprobs: {
    token: string;
    logprob: number;
    bytes: number[];
    top_logprobs: {
      token: string;
      logprob: number;
      bytes: number[];
    }[];
  }[];
}

export interface OllamaChatChunk {
  model: string;
  created_at: string;
  message: {
    role: "user" | "assistant" | "system";
    content: string;
  };
  done: boolean;
}

export interface OllamaEmbedRequest {
  model: string;
  input: string[];
  options?: {
    num_ctx?: number;
    repeat_penalty?: number;
  };
}

export interface OllamaEmbedResponse {
  embeddings: number[][];
}
