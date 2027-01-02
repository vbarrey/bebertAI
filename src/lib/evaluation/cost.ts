import type { TokenUsage } from "@/lib/ai/types";

// Dollars per million tokens. A cache write costs 1.25 times the input (5-minute cache); a Message Batch halves all.
const PRICES: { prefix: string; input: number; output: number; cacheRead: number }[] = [
  { prefix: "claude-opus-5-5", input: 4, output: 20, cacheRead: 0.2 },
  { prefix: "claude-sonnet-5-5", input: 2, output: 10, cacheRead: 0.1 },
  { prefix: "claude-sonnet-4-6", input: 3, output: 15, cacheRead: 0.3 },
];

export const NO_USAGE: TokenUsage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return { input: a.input + b.input, cacheWrite: a.cacheWrite + b.cacheWrite, cacheRead: a.cacheRead + b.cacheRead, output: a.output + b.output };
}

/** What `usage` cost on `model`, in dollars; null for a model without a known price. */
export function usageCost(model: string, usage: TokenUsage, { batch = false } = {}): number | null {
  const price = PRICES.find((entry) => model.startsWith(entry.prefix));
  if (!price) return null;
  const dollars = (usage.input * price.input + usage.cacheWrite * price.input * 1.25 + usage.cacheRead * price.cacheRead + usage.output * price.output) / 1_000_000;
  return batch ? dollars / 2 : dollars;
}
