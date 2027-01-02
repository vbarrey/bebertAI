import { ToolsUnsupportedError, type ToolCall, type ToolCallingClient, type ToolChatRequest, type ToolMessage, type ToolResult } from "@/lib/ai/tools";
import type { ChatSource, MessageFile } from "@/lib/ai/types";
import { AGENT_TOOLS, runTool, type AgentContext, type SourceRegistry, type ToolOutcome } from "./tools";

// A ceiling against a model going round in circles; MAX_RESULT_CHARS is what really bounds an answer.
export const MAX_TOOL_ROUNDS = 10;
// From this round (the 5th) the search is shown as a deeper one: the user knows why the answer takes longer.
export const DEEP_FROM_ROUND = 4;
// Calls run per round, the others answered as refused: a model asking 30 reads at once does not get them.
export const MAX_CALLS_PER_ROUND = 4;
// Characters of tool results sent back over the whole answer, checked before each call.
export const MAX_RESULT_CHARS = 60_000;
// What an image, or a PDF page, shown by view_file counts in MAX_RESULT_CHARS: about its tokens.
export const FILE_RESULT_CHARS = 6_000;
const MAX_LABEL_QUERY = 80;

// Told with the results of the last tool round: without it, a model often answers the round without tools with nothing.
export const LAST_ROUND_NOTE = "\n\n[Limite d'outils atteinte : réponds maintenant à la question avec ce que tu as déjà, sans appeler d'outil.]";
export const EMPTY_FINAL_ANSWER = "Réponse vide après la recherche dans les documents : reformulez ou précisez la question.";

// Same words as the classic answer cut by its limit (anthropic/provider.ts).
export const EMPTY_ANSWER_MAX_TOKENS = "Réponse vide : la limite de tokens a été atteinte avant la réponse (réflexion du modèle ?). L'administrateur doit augmenter le nombre maximal de tokens (Administration > Pipeline).";

export type AgentStep = { key: "SEARCHING" | "SEARCHING_IMAGES" | "LISTING" | "READING" | "LAYOUT" | "VIEWING"; label: string; deep?: boolean };

// Same shapes as the chat stream events they become.
export type AgentEvent =
  | { type: "step"; step: AgentStep }
  | { type: "sources"; sources: ChatSource[] }
  | { type: "content"; content: string }
  // The text of the turn so far is dropped: the model went on with tool calls.
  | { type: "content_reset" };

const filesChars = (files: MessageFile[] = []) =>
  files.reduce((total, file) => total + FILE_RESULT_CHARS * (file.type === "pdf" ? file.pages : 1), 0);

const shorten = (text: string) => text.length > MAX_LABEL_QUERY ? `${text.slice(0, MAX_LABEL_QUERY).trimEnd()}…` : text;

function stepOf(call: ToolCall, readDocuments: Set<string>): AgentStep {
  switch (call.name) {
    case "search":
      return {
        key: "SEARCHING",
        label: typeof call.input.requete === "string" && call.input.requete.trim() ? `Recherche « ${shorten(call.input.requete.trim())} »` : "Recherche",
      };
    case "search_image":
      return {
        key: "SEARCHING_IMAGES",
        label: typeof call.input.requete === "string" && call.input.requete.trim() ? `Recherche d'images « ${shorten(call.input.requete.trim())} »` : "Recherche d'images",
      };
    case "validate_block":
      return { key: "LAYOUT", label: "Mise en page" };
    case "get_block_spec":
      return { key: "LAYOUT", label: typeof call.input.type === "string" ? `Mise en page « ${shorten(call.input.type)} »` : "Mise en page" };
    case "read_document": {
      // The documents read so far, and this one unless it was read already.
      const count = readDocuments.size + (readDocuments.has(String(call.input.id)) ? 0 : 1);
      return { key: "READING", label: count === 1 ? "1 document lu" : `${count} documents lus` };
    }
    default:
      return { key: "LISTING", label: "Liste des documents" };
  }
}

/** A step of a round from DEEP_FROM_ROUND on, told as a deeper search. */
export function deepen(step: AgentStep, round: number): AgentStep {
  return round < DEEP_FROM_ROUND ? step : { ...step, label: `Recherche approfondie · ${step.label}`, deep: true };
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
  // label: the step of a view_file call, known once it ran.
  execute?: (call: ToolCall, context: AgentContext, sources: SourceRegistry) => Promise<ToolOutcome>;
}): AsyncGenerator<AgentEvent> {
  const messages: ToolMessage[] = [...request.messages];
  const rounds = Math.min(Math.max(maxToolRounds, 0), MAX_TOOL_ROUNDS);
  const readDocuments = new Set<string>();
  let resultChars = 0;

  // The round without tools gets one more try when it answers nothing.
  let emptyFinals = 0;

  for (let round = 0; ; round++) {
    const toolChoice = round < rounds ? "auto" : "none";
    let text = "";
    let calls: ToolCall[] = [];
    let providerData: unknown;
    let cut = false;

    for await (const event of client.chatWithTools({ ...request, messages, tools: AGENT_TOOLS, toolChoice })) {
      if (event.type === "text") {
        text += event.text;
        yield { type: "content", content: event.text };
      } else if (event.type === "tool_calls") {
        ({ calls, providerData } = event);
      } else if (event.type === "done" && event.stopReason === "max_tokens") {
        cut = true;
      }
    }

    // Cut while thinking or writing its calls: an empty answer must not be saved as complete.
    if (cut && !text && calls.length === 0) throw new Error(EMPTY_ANSWER_MAX_TOKENS);

    if (toolChoice === "none" && !text.trim()) {
      if (++emptyFinals > 1) throw new Error(EMPTY_FINAL_ANSWER);
      continue;
    }

    // Calls asked once tools are off cannot run: the text is the answer.
    if (calls.length === 0 || toolChoice === "none") return;

    yield { type: "content_reset" };
    // Opaque provider data (thinking blocks...) goes back intact with the calls it came with.
    messages.push({ role: "assistant", content: text, toolCalls: calls, ...(providerData !== undefined && { providerData }) });

    const results: ToolResult[] = [];
    for (const [index, call] of calls.entries()) {
      if (index >= MAX_CALLS_PER_ROUND) {
        results.push({ callId: call.id, content: `Limite de ${MAX_CALLS_PER_ROUND} appels par tour atteinte : cet appel n'a pas été exécuté.`, isError: true });
        continue;
      }
      if (resultChars >= MAX_RESULT_CHARS) {
        results.push({ callId: call.id, content: "Limite de lecture atteinte pour cette réponse : réponds avec ce que tu as déjà.", isError: true });
        continue;
      }

      const viewing = call.name === "view_file";
      if (!viewing) yield { type: "step", step: deepen(stepOf(call, readDocuments), round) };

      const before = sources.excerpts.length;
      const { label, ...result } = await execute(call, context, sources);
      if (viewing) yield { type: "step", step: deepen({ key: "VIEWING", label: label ?? "Fichier introuvable" }, round) };
      resultChars += result.content.length + filesChars(result.files);
      results.push(result);
      if (call.name === "read_document" && !result.isError) readDocuments.add(String(call.input.id));
      if (sources.excerpts.length > before) yield { type: "sources", sources: sources.sources() };
    }

    const last = results.at(-1);
    if (round === rounds - 1 && last) results[results.length - 1] = { ...last, content: last.content + LAST_ROUND_NOTE };
    messages.push({ role: "tool", results });
  }
}

/**
 * The agent's events, or the classic answer when the model refuses tools at its first call (ToolsUnsupportedError
 * before any event): same context, the user sees no difference. A refusal after the first event is an error.
 */
export async function* withClassicFallback<T>(agent: AsyncIterable<T>, classic: () => AsyncIterable<T>): AsyncGenerator<T> {
  let started = false;
  try {
    for await (const event of agent) {
      started = true;
      yield event;
    }
    return;
  } catch (error) {
    if (!(error instanceof ToolsUnsupportedError) || started) throw error;
    console.warn("Tools refused by the model, classic answer instead:", error.message);
  }
  yield* classic();
}
