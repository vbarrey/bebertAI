// The Ollama API on ollama.com, behind a bearer API key; Ollama local too, without key.
import { OllamaChatRequest, OllamaModel, OllamaChatChunk, OllamaChatResponse, OllamaEmbedRequest, OllamaEmbedResponse } from "./types";
import {
  OllamaError,
  OllamaConnectionError,
  OllamaRequestError,
  OllamaEmptyBodyResponseError,
} from "./errors";
import { OllamaCloudConfiguration } from "./config";

export class OllamaCloudClient {
  constructor(private readonly config: OllamaCloudConfiguration) {}

  async *chat(input: OllamaChatRequest, signal?: AbortSignal): AsyncGenerator<OllamaChatChunk> {
    let hasContent = false;
    for await (const chunk of this.chatStream(input, signal)) {
      if (chunk.done && !hasContent && !chunk.message.content) {
        throw new OllamaError(
          chunk.done_reason === "length"
            ? `Réponse vide : la limite de ${chunk.eval_count} tokens a été atteinte avant la réponse (réflexion du modèle ?). L'administrateur doit augmenter le nombre maximal de tokens ou désactiver la réflexion (Administration > Pipeline).`
            : `Réponse vide du modèle (done_reason: ${chunk.done_reason}).`,
        );
      }
      if (chunk.message.content === "") continue;
      hasContent = true;
      yield {
        created_at: chunk.created_at,
        model: chunk.model,
        message: { role: "assistant", content: chunk.message.content },
        done: chunk.done,
      };
    }
  }

  // Every NDJSON line of /api/chat as Ollama sends it: tool calls included.
  async *chatStream(input: OllamaChatRequest, signal?: AbortSignal): AsyncGenerator<OllamaChatResponse> {
    const res = await this.request("/api/chat", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    });

    if (!res.body) {
      throw new OllamaEmptyBodyResponseError();
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    let buffer = "";
    // Closes the connection when the caller stops reading (answer stopped by the user): Ollama stops generating.
    try {
      while (true) {
        const { value, done } = await reader.read();

        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (!line.trim()) continue;
          yield JSON.parse(line) as OllamaChatResponse;
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  async models(): Promise<OllamaModel[]> {
    const res = await this.request("/api/tags", { method: "GET" });

    const data = await res.json();
    return data.models;
  }

  async embed(input: OllamaEmbedRequest): Promise<OllamaEmbedResponse> {
    const res = await this.request("/api/embed", { method: "POST", body: JSON.stringify(input) });
    return res.json();
  }

  // /api/tags answers without key: a chat without model checks the key (refused before the model) and generates nothing.
  async checkApiKey(): Promise<void> {
    try {
      await this.request("/api/chat", {
        method: "POST",
        body: JSON.stringify({ model: "", messages: [], stream: false }),
      });
    } catch (error) {
      // Key accepted, then the request refused for its missing model.
      if (error instanceof OllamaRequestError) return;
      throw error;
    }
  }

  // No API lists the models of the account plan: a one-token answer tells, 402 when the model needs usage credits.
  async requiresCredits(model: string): Promise<boolean | undefined> {
    try {
      await this.request("/api/chat", {
        method: "POST",
        body: JSON.stringify({ model, messages: [{ role: "user", content: "ok" }], stream: false, options: { num_predict: 1 } }),
      });
      return false;
    } catch (error) {
      if (error instanceof OllamaRequestError && error.status === 402) return true;
      // Unknown: rate limited, unreachable...
      return undefined;
    }
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${this.config.host}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
        },
      });
    } catch (error) {
      throw new OllamaConnectionError({ cause: error });
    }

    if (res.status === 401) {
      throw new OllamaError("Clé API Ollama Cloud refusée : l'administrateur doit la vérifier (Administration > Fournisseurs et modèles).");
    }

    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new OllamaRequestError(res.status, body?.error ?? res.statusText);
    }

    return res;
  }
}
