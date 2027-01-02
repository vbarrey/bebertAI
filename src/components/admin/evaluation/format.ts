/** A share from 0 to 1 as "82 %", "—" when unknown. */
export function formatShare(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${Math.round(value * 100)} %`;
}

/** A judge's mean mark from 1 to 5 as "4,2", "—" when unknown. */
export function formatMark(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : value.toFixed(1).replace(".", ",");
}
