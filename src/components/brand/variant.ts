export type BebertExpression = "idle" | "waving" | "thinking" | "reading" | "happy" | "shrug";

/** The drawing for a size in px: arms from 48 px, only the eyes and the body under 20 px. */
export function bebertVariant(size: number): "full" | "armless" | "tiny" {
  return size < 20 ? "tiny" : size < 48 ? "armless" : "full";
}
