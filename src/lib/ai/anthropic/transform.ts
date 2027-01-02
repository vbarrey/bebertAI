import type Anthropic from "@anthropic-ai/sdk";
import { Capability } from "@prisma/client";
import { AIModelInfo, ChatRequestInput, MessageFile, TokenUsage } from "../types";
import type { DescribeImageRequest, ToolChatRequest } from "../tools";

// No response length in the pipeline: room for the answer and the model thinking.
const DEFAULT_MAX_TOKENS = 16000;

export function toAppModel(model: Anthropic.ModelInfo): AIModelInfo {
  return {
    name: model.id,
    displayName: model.display_name,
    // Claude models only generate, and all call tools, read images and PDF: Anthropic has no embedding API.
    capabilities: [Capability.GENERATION, Capability.TOOLS, Capability.VISION, Capability.DOCUMENTS],
    // Every call is paid with the account credits.
    requiresCredits: true,
  };
}

/**
 * Without `think`, as little thinking as each model allows: the 5.5 models think by default, and their thinking counts
 * in max_tokens, so a short call (a title in 64 tokens, a translation) came back empty or cut. Haiku turns it off,
 * Sonnet keeps it only between tool calls, Opus cannot turn it off and thinks at low effort; older models do not think
 * when nothing is sent.
 */
function noThinking(modelName: string): Pick<Anthropic.MessageStreamParams, "thinking" | "output_config"> {
  if (modelName.startsWith("claude-haiku-5")) return { thinking: { type: "disabled" }, output_config: { effort: "low" } };
  if (modelName.startsWith("claude-sonnet-5-5")) return { thinking: { type: "between_tools" } as unknown as Anthropic.ThinkingConfigParam };
  if (modelName.startsWith("claude-opus-5")) return { output_config: { effort: "low" } };
  return {};
}

/**
 * The thinking and output settings of a request, the same with or without tools: adaptive thinking with `think`, else
 * noThinking; the JSON format, when asked, joins the output settings.
 */
function thinkingParams(input: { modelName: string; think?: boolean; format?: Record<string, unknown> }): Pick<Anthropic.MessageStreamParams, "thinking" | "output_config"> {
  const { thinking, output_config } = input.think ? { thinking: { type: "adaptive" as const }, output_config: undefined } : noThinking(input.modelName);
  // Claude requires every object of the schema to close its properties.
  const format = input.format
    ? { format: { type: "json_schema" as const, schema: { additionalProperties: false, ...input.format } } }
    : {};

  return {
    ...(thinking ? { thinking } : {}),
    ...(output_config || input.format ? { output_config: { ...output_config, ...format } } : {}),
  };
}

/**
 * The system prompt as a cached block: it is the same for every question (the agent's instructions, the blocks' specs,
 * the tools before it), read at a tenth of the price while the cache lives (5 minutes, renewed by each read).
 */
function cachedSystem(system: string): Anthropic.TextBlockParam[] {
  return [{ type: "text", text: system, cache_control: { type: "ephemeral" } }];
}

/** The tokens of a finished request. */
export function toUsage(usage: Anthropic.Usage): TokenUsage {
  return {
    input: usage.input_tokens,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    output: usage.output_tokens,
  };
}

function fileBlock(file: MessageFile): Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam {
  return file.type === "image"
    ? { type: "image", source: { type: "base64", media_type: file.mimeType, data: file.data } }
    : { type: "document", source: { type: "base64", media_type: "application/pdf", data: file.data }, title: file.name };
}

/** The files first, then the text (Claude refuses an empty text block). */
function userContent(content: string, files: MessageFile[] | undefined): Anthropic.MessageParam["content"] {
  if (!files?.length) return content;
  return [...files.map(fileBlock), ...(content ? [{ type: "text" as const, text: content }] : [])];
}

/**
 * The system messages go to the system prompt. The temperature is not sent: current Claude models refuse it.
 */
export function toAnthropicChatRequest(input: ChatRequestInput): Anthropic.MessageStreamParams {
  const system = input.messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");

  return {
    model: input.modelName,
    max_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
    ...(system ? { system: cachedSystem(system) } : {}),
    messages: input.messages
      .filter((message) => message.role !== "system")
      .map((message) => ({ role: message.role as "user" | "assistant", content: userContent(message.content, message.files) })),
    ...thinkingParams(input),
  };
}

/** The image first, then the prompt, without thinking: a transcription needs none. */
export function toAnthropicVisionRequest(input: DescribeImageRequest): Anthropic.MessageStreamParams {
  return {
    model: input.model,
    max_tokens: input.maxTokens,
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: input.mimeType, data: input.image.toString("base64") } },
        { type: "text", text: input.prompt },
      ],
    }],
    ...thinkingParams({ modelName: input.model, format: input.format }),
  };
}

/**
 * Like toAnthropicChatRequest, with the tools. The tool results go back in a user message. An assistant turn ending
 * with calls is sent back as Claude wrote it, from its providerData: its thinking blocks must come back unchanged.
 */
export function toAnthropicToolRequest(input: ToolChatRequest): Anthropic.MessageStreamParams {
  const system = input.messages
    .flatMap((message) => (message.role === "system" ? [message.content] : []))
    .join("\n\n");

  const messages = input.messages.flatMap((message): Anthropic.MessageParam[] => {
    switch (message.role) {
      case "system":
        return [];
      case "user":
        return [{ role: "user", content: userContent(message.content, message.files) }];
      case "tool":
        return [{
          role: "user",
          content: message.results.map((result) => ({
            type: "tool_result",
            tool_use_id: result.callId,
            content: result.files?.length ? [{ type: "text" as const, text: result.content }, ...result.files.map(fileBlock)] : result.content,
            ...(result.isError ? { is_error: true } : {}),
          })),
        }];
      case "assistant": {
        const calls = message.toolCalls ?? [];
        if (!calls.length) return [{ role: "assistant", content: message.content }];
        const written = message.providerData as Anthropic.ContentBlockParam[] | undefined;
        if (written) return [{ role: "assistant", content: written }];
        return [{
          role: "assistant",
          content: [
            // Claude refuses an empty text block.
            ...(message.content ? [{ type: "text" as const, text: message.content }] : []),
            ...calls.map((call) => ({ type: "tool_use" as const, id: call.id, name: call.name, input: call.input })),
          ],
        }];
      }
    }
  });

  return {
    model: input.modelName,
    max_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
    ...(system ? { system: cachedSystem(system) } : {}),
    // The conversation so far cached too: each round of the agent sends it again with the new tool results after it.
    cache_control: { type: "ephemeral" },
    messages,
    tools: input.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
    })),
    tool_choice: { type: input.toolChoice ?? "auto" },
    ...thinkingParams(input),
  };
}
