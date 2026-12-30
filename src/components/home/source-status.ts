import type { IndexingStatus } from "@prisma/client";

export type SourceStatus = {
  // All the user's documents, whatever their status: none is the first run.
  total: number;
  // Indexed: the chat searches them.
  ready: number;
  // Waiting for the worker or being read.
  reading: number;
  // Share of the documents ready among those ready or being read, 0 to 100; null when none is being read.
  progress: number | null;
  // What the banner says first.
  headline: string;
  // "2 sur 3 documents prêts", while documents are being read.
  progressLabel: string;
};

const plural = (count: number, singular: string, several: string) => (count > 1 ? several : singular);

/** What the home page tells of the user's documents, from their count by indexing status. */
export function sourceStatus(counts: Partial<Record<IndexingStatus, number>>): SourceStatus {
  const total = Object.values(counts).reduce((sum, count) => sum + (count ?? 0), 0);
  const ready = counts.PROCESSED ?? 0;
  const reading = (counts.PENDING ?? 0) + (counts.PROCESSING ?? 0);
  const read = ready + reading;

  return {
    total,
    ready,
    reading,
    progress: reading > 0 ? Math.floor((100 * ready) / read) : null,
    headline: ready > 0
      ? `${ready} ${plural(ready, "document prêt", "documents prêts")}`
      : reading > 0
        ? "Vos documents sont en cours de préparation"
        : "Aucun document prêt pour l'instant",
    progressLabel: `${ready} sur ${read} ${plural(read, "document prêt", "documents prêts")}`,
  };
}
