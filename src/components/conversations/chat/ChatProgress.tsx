"use client";

import dynamic from "next/dynamic";
import { AnimatePresence, motion } from "motion/react";
import { Eye, Images } from "lucide-react";

import type { BebertExpression } from "@/components/brand/variant";
import { TruncatedText } from "@/components/ui/truncated-text";
import { chatStepLabel, type ChatStep } from "@/lib/ai/chat/steps";

// 48 px: under it Bebert loses his arms and what he holds (thinking bubbles, the sheet, the cards).
const BEBERT_SIZE = 48;

// Not in the page's first load; the same room while it loads.
export const ChatBebert = dynamic(() => import("@/components/brand/Bebert").then((module) => module.Bebert), {
  ssr: false,
  loading: () => <span className="inline-block size-12 shrink-0" />,
});

function expressionOf(step: ChatStep): BebertExpression {
  if (step.deep && step.key !== "LAYOUT") return "deep";
  switch (step.key) {
    case "READING":
    case "VIEWING":
      return "reading";
    case "LAYOUT":
      return "layout";
    case "WRITING":
      return "idle";
    default:
      return "thinking";
  }
}

type ChatProgressProps = {
  step: ChatStep;
};

/**
 * Current step of the answer being prepared, with Bebert thinking or reading: each new step wipes the previous one
 * out from left to right.
 */
export function ChatProgress({ step }: ChatProgressProps) {
  const label = chatStepLabel(step);

  return (
    <div role="status" aria-live="polite" className="flex min-w-0 items-center gap-2 text-sm">
      <ChatBebert expression={expressionOf(step)} size={BEBERT_SIZE} className="shrink-0" />
      {step.key === "VIEWING" && <Eye className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      {step.key === "SEARCHING_IMAGES" && <Images className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={label}
          className="chat-progress-shimmer min-w-0"
          initial={{ clipPath: "inset(0 100% 0 0)" }}
          animate={{ clipPath: "inset(0 0% 0 0)" }}
          exit={{ clipPath: "inset(0 0 0 100%)" }}
          transition={{ duration: 0.3, ease: "easeInOut" }}
        >
          <TruncatedText>{`${label}…`}</TruncatedText>
        </motion.span>
      </AnimatePresence>
    </div>
  );
}
