export type BebertExpression = "idle" | "waving" | "thinking" | "reading" | "layout" | "deep" | "happy" | "shrug";

/** The drawing for a size in px: arms from 48 px, only the eyes and the body under 20 px. */
export function bebertVariant(size: number): "full" | "armless" | "tiny" {
  return size < 20 ? "tiny" : size < 48 ? "armless" : "full";
}

/** The next blink: in 2.5 to 6 s, one time in four twice. */
export function nextBlink(random = Math.random): { delay: number; double: boolean } {
  return { delay: 2500 + random() * 3500, double: random() < 0.25 };
}
