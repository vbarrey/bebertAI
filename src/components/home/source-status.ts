import type { IndexingStatus } from "@prisma/client";

export type SourceStatus = {
  // Indexed: the chat searches them.
  ready: number;
  // Waiting for the worker or being read.
  reading: number;
  // Share of the documents ready among those ready or being read, 0 to 100; null when none is being read.
  progress: number | null;
  readyLabel: string;
};

const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? "s" : ""}`;

/** What the home page tells of the user's documents, from their count by indexing status. */
export function sourceStatus(counts: Partial<Record<IndexingStatus, number>>): SourceStatus {
  const ready = counts.PROCESSED ?? 0;
  const reading = (counts.PENDING ?? 0) + (counts.PROCESSING ?? 0);

  return {
    ready,
    reading,
    progress: reading > 0 ? Math.floor((100 * ready) / (ready + reading)) : null,
    readyLabel: `${plural(ready, "document")} ${ready > 1 ? "prêts" : "prêt"}`,
  };
}
