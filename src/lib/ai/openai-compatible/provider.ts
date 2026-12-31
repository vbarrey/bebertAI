import { AIModelInfo, ChatChunk, ChatRequestInput, Embedding, EmbedRequest, Message } from "../types";
import { AIProviderClient } from "../provider";
import { DescribeImageRequest, ImageDescription, VisionClient } from "../tools";
import { ProviderError } from "../errors";
import { pdfFilesAsText } from "@/lib/rag/context";

const RATE_LIMIT_RETRIES = 6;

export type OpenAICompatibleConfiguration = { baseUrl: string; apiKey?: string; defaultModel?: string };

/**
 * The base URL ends with /v1 (vLLM: http://127.0.0.1:8001/v1); the key is optional, a local server has none. Throws
 * with a message for the admin.
 */
export function parseOpenAICompatibleConfig(config: unknown): OpenAICompatibleConfiguration {
  const { baseUrl, apiKey, defaultModel } = (config ?? {}) as Record<string, unknown>;
  const url = typeof baseUrl === "string" && URL.canParse(baseUrl) ? new URL(baseUrl) : null;
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("L'URL de base doit être une adresse http(s), par exemple http://127.0.0.1:8001/v1.");
  }
  // fetch refuses them, and would repeat the password in its error.
  if (url.username || url.password) {
    throw new Error("L'URL de base ne doit pas contenir d'identifiant ni de mot de passe : mettez la clé dans « Clé API ».");
  }
  if ((apiKey != null && typeof apiKey !== "string") || (defaultModel != null && typeof defaultModel !== "string")) {
    throw new Error("Invalid OpenAI-compatible configuration");
  }
  return { baseUrl: url.href.replace(/\/+$/, ""), apiKey: apiKey || undefined, defaultModel: defaultModel || undefined };
}

/** A server on this machine or its network: a Docker service name (no dot), a loopback or private address. */
export function isLocalUrl(baseUrl: string): boolean {
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "");
  return !host.includes(".") || host === "host.docker.internal" || host === "::1"
    || /^(127|10)\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

/** `status`: the HTTP status of a refused request, read by retryWhileBusy (503: server overloaded). */
export class OpenAICompatibleError extends ProviderError {
  constructor(message: string, public status?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = "OpenAICompatibleError";
  }
}

type Completion = { choices: { message: { content: string | null }; finish_reason: string | null }[] };
type CompletionChunk = { choices?: { delta?: { content?: string | null } }[] };

/**
 * A server with the OpenAI API (vLLM, llama.cpp, LM Studio...): chat, vision with base64 images, embedding, answers
 * following a JSON schema. The models listed by /models have no capability: the admin sets them on each model.
 */
export class OpenAICompatibleProvider implements AIProviderClient, VisionClient {
  // Named in the error messages.
  protected label = "Le serveur compatible OpenAI";

  /** `asleep`: for a local server, whether the full pause of the indexing put its models to sleep. */
  constructor(
    public id: string,
    public name: string,
    protected config: OpenAICompatibleConfiguration,
    private readonly asleep?: () => Promise<boolean>,
  ) {}

  async models(): Promise<AIModelInfo[]> {
    const { data } = await (await this.send("/models")).json() as { data: { id: string }[] };
    return data.map(({ id }) => ({ name: id }));
  }

  // Reachable and the key accepted.
  async checkApiKey(): Promise<void> {
    await this.send("/models");
  }

  async *chat(input: ChatRequestInput): AsyncGenerator<ChatChunk> {
    const res = await this.send("/chat/completions", { ...completionBody(input, input.messages.map(toOpenAIMessage)), stream: true }, input.signal);
    for await (const chunk of serverSentEvents<CompletionChunk>(res)) {
      const content = chunk.choices?.[0]?.delta?.content;
      if (content) yield { role: "assistant", content };
    }
  }

  async describeImage(input: DescribeImageRequest): Promise<ImageDescription> {
    const image = { type: "image_url", image_url: { url: `data:${input.mimeType};base64,${input.image.toString("base64")}` } };
    const messages = [{ role: "user", content: [image, { type: "text", text: input.prompt }] }];
    const res = await this.send("/chat/completions", completionBody({
      modelName: input.model, maxTokens: input.maxTokens, temperature: input.temperature, format: input.format, think: false,
    }, messages), input.signal);
    const [choice] = ((await res.json()) as Completion).choices;
    return { text: choice?.message.content ?? "", truncated: choice?.finish_reason === "length" };
  }

  async embed(input: EmbedRequest): Promise<Embedding[]> {
    const res = await this.send("/embeddings", { model: input.model, input: input.input, encoding_format: "float" });
    const { data } = await res.json() as { data: { embedding: number[]; index: number }[] };
    return data.sort((a, b) => a.index - b.index).map(({ embedding }) => embedding);
  }

  async updateConfig(config: unknown): Promise<void> {
    this.config = parseOpenAICompatibleConfig(config);
  }

  // The message of a refused request; DeepInfra tells its own statuses.
  protected refusal(status: number, detail: string): string {
    if (status === 401 || status === 403) return `${this.label} refuse la clé API.`;
    return `${this.label} a refusé la requête (STATUS ${status}) : ${detail}`;
  }

  // GET without body, POST with. A 429 is waited out, longer each time.
  protected async send(path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;

    // A request to a sleeping vLLM hangs, then kills its engine, which restarts with its weights on the GPU.
    // 423: not a busy server, retryWhileBusy does not send it again.
    if (body !== undefined && await this.asleep?.()) {
      throw new OpenAICompatibleError(
        "L'indexation est en pause et le GPU libéré : ce modèle local est endormi. Reprenez l'indexation depuis l'administration.",
        423,
      );
    }

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${this.config.baseUrl}${path}`, body === undefined
          ? { headers, signal, redirect: "error" }
          : { method: "POST", headers, body: JSON.stringify(body), signal, redirect: "error" });
      } catch (error) {
        // An inference server does not redirect: a redirect is refused here, not followed to an internal address.
        throw new OpenAICompatibleError(`Impossible de joindre ${this.label} (${this.config.baseUrl}).`, undefined, { cause: error });
      }

      if (res.status === 429 && attempt < RATE_LIMIT_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
        continue;
      }
      if (!res.ok) {
        // OpenAI and vLLM: { error: { message } }; DeepInfra: { detail: { error } }.
        const json = await res.json().catch(() => null);
        const detail = json?.error?.message ?? json?.detail?.error ?? json?.detail ?? json?.message;
        throw new OpenAICompatibleError(this.refusal(res.status, typeof detail === "string" ? detail : res.statusText), res.status);
      }
      return res;
    }
  }
}

/** Images as base64 image_url parts, PDF as text after the content. */
export function toOpenAIMessage({ role, content, files }: Message) {
  if (!files?.length) return { role, content };
  const images = files.flatMap((file) => (file.type === "image" ? [{ type: "image_url", image_url: { url: `data:${file.mimeType};base64,${file.data}` } }] : []));
  return { role, content: [...images, { type: "text", text: content + pdfFilesAsText(files) }] };
}

function completionBody(input: Omit<ChatRequestInput, "messages">, messages: Message[] | object[]) {
  return {
    model: input.modelName,
    messages,
    temperature: input.temperature,
    max_tokens: input.maxTokens,
    // vLLM's name for it; ignored by the servers without it.
    ...(input.repeatPenalty && { repetition_penalty: input.repeatPenalty }),
    ...(input.format && { response_format: { type: "json_schema", json_schema: { name: "answer", schema: input.format } } }),
    // Qwen3 and the other thinking models served by vLLM: no thinking before the answer. Ignored by the others.
    ...(input.think === false && { chat_template_kwargs: { enable_thinking: false } }),
  };
}

async function* serverSentEvents<T>(res: Response): AsyncGenerator<T> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    buffer += read.value;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (data && data !== "[DONE]") yield JSON.parse(data) as T;
    }
  }
}
