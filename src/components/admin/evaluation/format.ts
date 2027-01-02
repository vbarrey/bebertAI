/** A share from 0 to 1 as "82 %", "—" when unknown. */
export function formatShare(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${Math.round(value * 100)} %`;
}

/** A judge's mean mark from 1 to 5 as "4,2", "—" when unknown. */
export function formatMark(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : value.toFixed(1).replace(".", ",");
}

/** What a run cost, "4,20 $ (réponses 3,10 $, jugement 1,10 $)"; the tokens when a price is unknown. */
export function formatDollars(cost: { answers: { dollars: number | null }; judge: { dollars: number | null } }): string {
  const dollars = (value: number) => `${value.toFixed(2).replace(".", ",")} $`;
  const { answers, judge } = cost;
  if (answers.dollars === null || judge.dollars === null) return "Coût : prix du modèle inconnu";
  return `${dollars(answers.dollars + judge.dollars)} (réponses ${dollars(answers.dollars)}, jugement ${dollars(judge.dollars)})`;
}
