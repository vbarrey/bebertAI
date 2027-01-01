import type { AIProviderClient } from "@/lib/ai/provider";
import type { Message } from "@/lib/ai/types";

const SYSTEM_PROMPT = `Tu reformules la dernière question d'une conversation en une requête de recherche autonome, pour un moteur de recherche documentaire.
- Remplace les pronoms et les références implicites (« ça », « il », « ce document », « le rapport avec… ») par ce qu'ils désignent dans la conversation : noms propres, dates, références de documents.
- Garde la langue et l'intention de la question ; n'y réponds pas.
- Si la question se comprend déjà seule, recopie-la telle quelle.
Réponds uniquement par la requête, sur une ligne, sans guillemets.`;

// The last exchanges are enough to resolve a reference; long answers are cut, their blocks dropped.
const TURNS = 4;
const MAX_CHARS = 1200;
const MAX_TOKENS = 120;

/** The conversation as the rewriter reads it, or null for a first question: nothing to resolve. */
export function rewriterInput(messages: Message[]): string | null {
  const question = messages.at(-1);
  const earlier = messages.slice(0, -1).slice(-TURNS);
  if (!question || earlier.length === 0) return null;

  const lines = earlier.map(({ role, content }) => {
    const text = content.replace(/```[\s\S]*?```/g, "").replace(/\s+/g, " ").trim();
    return `${role === "user" ? "Utilisateur" : "Assistant"} : ${text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text}`;
  });

  return `Conversation :\n${lines.join("\n")}\n\nDernière question : ${question.content}`;
}

/**
 * A follow-up question ("quel est le rapport avec les chars ?") made searchable on its own with the small model.
 * The question itself when there is no earlier message or the model fails: the search never depends on it.
 */
export async function standaloneQuery(provider: AIProviderClient, modelName: string, messages: Message[]): Promise<string> {
  const question = messages.at(-1)?.content ?? "";
  const input = rewriterInput(messages);
  if (!input) return question;

  let answer = "";
  try {
    for await (const chunk of provider.chat({
      modelName,
      messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: input }],
      temperature: 0,
      maxTokens: MAX_TOKENS,
      think: false,
    })) {
      answer += chunk.content;
    }
  } catch (error) {
    console.warn(`[QueryRewriter] Rewriting failed with ${modelName}, the question is searched as typed:`, error);
  }

  const query = answer.trim().split("\n")[0]!.replace(/^["«\s]+|["»\s]+$/g, "");
  return query || question;
}
