import type { ToolCall, ToolCallingClient, ToolChatRequest, ToolMessage, ToolResult } from "@/lib/ai/tools";
import type { ChatSource } from "@/lib/ai/types";
import { AGENT_TOOLS, runTool, type AgentContext, type SourceRegistry } from "./tools";

export const MAX_TOOL_ROUNDS = 4;

export type AgentStep = { key: "SEARCHING" | "LISTING" | "READING"; label: string };

// Same shapes as the chat stream events they become.
export type AgentEvent =
  | { type: "step"; step: AgentStep }
  | { type: "sources"; sources: ChatSource[] }
  | { type: "content"; content: string }
  // The text of the turn so far is dropped: the model went on with tool calls.
  | { type: "content_reset" };

function stepOf(call: ToolCall, readDocuments: Set<string>): AgentStep {
  switch (call.name) {
    case "rechercher":
      return {
        key: "SEARCHING",
        label: typeof call.input.requete === "string" && call.input.requete.trim() ? `Recherche « ${call.input.requete.trim()} »` : "Recherche",
      };
    case "lire_document": {
      readDocuments.add(String(call.input.id));
      const count = readDocuments.size;
      return { key: "READING", label: count === 1 ? "1 document lu" : `${count} documents lus` };
    }
    default:
      return { key: "LISTING", label: "Liste des documents" };
  }
}

/**
 * The agent answer: the model calls the read-only tools for at most `maxToolRounds` turns, then must answer in text.
 * A question the first pass context answers costs one call. Throws ToolsUnsupportedError from the first call, before
 * any event, when the model refuses tools: the caller falls back to the classic answer.
 */
export async function* runAgentLoop({
  client,
  request,
  context,
  sources,
  maxToolRounds,
  execute = runTool,
}: {
  client: ToolCallingClient;
  // The model and its settings, with agentMessages() as messages.
  request: Omit<ToolChatRequest, "tools" | "toolChoice">;
  context: AgentContext;
  // Holds the first pass excerpts already.
  sources: SourceRegistry;
  maxToolRounds: number;
  execute?: (call: ToolCall, context: AgentContext, sources: SourceRegistry) => Promise<ToolResult>;
}): AsyncGenerator<AgentEvent> {
  const messages: ToolMessage[] = [...request.messages];
  const rounds = Math.min(Math.max(maxToolRounds, 0), MAX_TOOL_ROUNDS);
  const readDocuments = new Set<string>();

  for (let round = 0; ; round++) {
    const toolChoice = round < rounds ? "auto" : "none";
    let text = "";
    let calls: ToolCall[] = [];

    for await (const event of client.chatWithTools({ ...request, messages, tools: AGENT_TOOLS, toolChoice })) {
      if (event.type === "text") {
        text += event.text;
        yield { type: "content", content: event.text };
      } else if (event.type === "tool_calls") {
        calls = event.calls;
      }
    }

    // Calls asked once tools are off cannot run: the text is the answer.
    if (calls.length === 0 || toolChoice === "none") return;

    yield { type: "content_reset" };
    messages.push({ role: "assistant", content: text, toolCalls: calls });

    const results: ToolResult[] = [];
    for (const call of calls) {
      yield { type: "step", step: stepOf(call, readDocuments) };

      const before = sources.excerpts.length;
      results.push(await execute(call, context, sources));
      if (sources.excerpts.length > before) yield { type: "sources", sources: sources.sources() };
    }

    messages.push({ role: "tool", results });
  }
}
