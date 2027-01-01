"use client";

import dynamic from "next/dynamic";
import { AnimatePresence, motion } from "motion/react";
import { Eye, Images } from "lucide-react";

import { TruncatedText } from "@/components/ui/truncated-text";
import { chatStepLabel, type ChatStep } from "@/lib/ai/chat/steps";

const BEBERT_SIZE = 24;

// Not in the page's first load; the same room while it loads.
export const ChatBebert = dynamic(() => import("@/components/brand/Bebert").then((module) => module.Bebert), {
  ssr: false,
  loading: () => <span className="inline-block size-6 shrink-0" />,
});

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
      <ChatBebert expression={step.key === "READING" || step.key === "VIEWING" ? "reading" : "thinking"} size={BEBERT_SIZE} className="shrink-0" />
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
