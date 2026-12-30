import type Anthropic from "@anthropic-ai/sdk";
import { Capability } from "@prisma/client";
import { AIModelInfo, ChatRequestInput } from "../types";
import type { ToolChatRequest } from "../tools";

// No response length in the pipeline: room for the answer and the model thinking.
const DEFAULT_MAX_TOKENS = 16000;

export function toAppModel(model: Anthropic.ModelInfo): AIModelInfo {
  return {
    name: model.id,
    displayName: model.display_name,
    // Claude models only generate, and all call tools: Anthropic has no embedding API.
    capabilities: [Capability.GENERATION, Capability.TOOLS],
    // Every call is paid with the account credits.
    requiresCredits: true,
  };
}

/**
 * The system messages go to the system prompt. The temperature is not sent: current Claude models refuse it.
 * `think: false` sends no thinking setting (Claude Opus 5.5 cannot disable it, older models then do not think).
 */
export function toAnthropicChatRequest(input: ChatRequestInput): Anthropic.MessageStreamParams {
  const system = input.messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");

  return {
    model: input.modelName,
    max_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
    ...(system ? { system } : {}),
    messages: input.messages
      .filter((message) => message.role !== "system")
      .map((message) => ({ role: message.role as "user" | "assistant", content: message.content })),
    ...(input.think ? { thinking: { type: "adaptive" } } : {}),
    // Claude requires every object of the schema to close its properties.
    ...(input.format
      ? { output_config: { format: { type: "json_schema", schema: { additionalProperties: false, ...input.format } } } }
      : {}),
  };
}

/**
 * Like toAnthropicChatRequest, with the tools. The tool results go back in a user message. An assistant turn ending
 * with calls is sent back as Claude wrote it when `turns` has it (keyed by its first call id): its thinking blocks
 * must come back unchanged, the ToolMessage has no room for them.
 */
export function toAnthropicToolRequest(
  input: ToolChatRequest,
  turns: ReadonlyMap<string, Anthropic.ContentBlockParam[]> = new Map(),
): Anthropic.MessageStreamParams {
  const system = input.messages
    .flatMap((message) => (message.role === "system" ? [message.content] : []))
    .join("\n\n");

  const messages = input.messages.flatMap((message): Anthropic.MessageParam[] => {
    switch (message.role) {
      case "system":
        return [];
      case "user":
        return [{ role: "user", content: message.content }];
      case "tool":
        return [{
          role: "user",
          content: message.results.map((result) => ({
            type: "tool_result",
            tool_use_id: result.callId,
            content: result.content,
            ...(result.isError ? { is_error: true } : {}),
          })),
        }];
      case "assistant": {
        const calls = message.toolCalls ?? [];
        if (!calls.length) return [{ role: "assistant", content: message.content }];
        const written = turns.get(calls[0].id);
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
    ...(system ? { system } : {}),
    messages,
    tools: input.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
    })),
    tool_choice: { type: input.toolChoice ?? "auto" },
    ...(input.think ? { thinking: { type: "adaptive" } } : {}),
  };
}
