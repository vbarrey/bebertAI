"use client";

import type { ReactNode } from "react";
import { motion } from "motion/react";
import { FileText } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Markdown, SafeLink } from "@/components/ui/markdown";
import { citedSource, citedSources, linkCitations, stripDocumentFrames } from "@/lib/ai/chat/citations";
import type { ChatSource } from "@/lib/ai/types";
import { splitBlocks } from "@/lib/ai/blocks";
import { ChatBlock, type Ask } from "./ChatBlocks";
import { ChatBebert } from "./ChatProgress";

const MAX_NAME_LENGTH = 28;

function shortName(name: string): string {
  return name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH).trimEnd()}…` : name;
}

// The file itself for now; the chunk bounding box once a document viewer exists.
function sourceHref(source: ChatSource): string {
  return `/api/documents/${source.documentId}`;
}

/** The source on hover: the document, the excerpt number and page, the start of the excerpt. */
function SourceHoverCard({ source, number, children }: { source: ChatSource; number: number; children: ReactNode }) {
  return (
    <HoverCard openDelay={200} closeDelay={100}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>

      <HoverCardContent align="start" className="w-80 space-y-2">
        <p className="flex items-start gap-2 font-medium">
          <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="break-words">{source.documentName}</span>
        </p>

        <p className="text-muted-foreground">
          Extrait {number}{source.pageNumber ? ` · page ${source.pageNumber}` : ""}
        </p>

        {source.preview && (
          <p className="line-clamp-6 border-l-2 pl-2 text-foreground/80">{source.preview}</p>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * The answer, its citations of sources ("[2]", "Extrait 3") linked to them: a numbered mark, or the cited words,
 * that opens the document and shows the excerpt on hover. `ask`, for the last answer only, shows its suggestions.
 */
export function AnswerMarkdown({ content, sources = [], streaming = false, ask }: {
  content: string;
  sources?: ChatSource[];
  streaming?: boolean;
  ask?: Ask;
}) {
  // Its blocks (lib/ai/blocks.ts) between its Markdown parts.
  return splitBlocks(content, { streaming, sourceCount: sources.length }).map((segment, index) =>
    segment.kind === "block" ? <ChatBlock key={index} block={segment.block} ask={ask} sources={sources} />
    // A block still being written: nothing, no raw JSON (Bebert says « Mise en page » under the answer).
    : segment.kind === "pending" ? null
    : <CitedMarkdown key={index} content={segment.text} sources={sources} />);
}

function CitedMarkdown({ content, sources }: { content: string; sources: ChatSource[] }) {
  return (
    <Markdown
      content={linkCitations(stripDocumentFrames(content), sources.length)}
      components={{
        a: ({ href, children }) => {
          const number = citedSource(href);
          const source = number ? sources[number - 1] : undefined;

          if (!number || !source) return <SafeLink href={href}>{children}</SafeLink>;

          const isMark = String(children) === String(number);

          return (
            <SourceHoverCard source={source} number={number}>
              <a
                href={sourceHref(source)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Source ${number} : ${source.documentName}`}
                className={isMark
                  ? "mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded bg-signal px-1 align-super text-[0.65rem] font-semibold text-signal-foreground no-underline transition-colors hover:bg-signal/80"
                  : "underline decoration-dotted underline-offset-4 hover:text-primary"}
              >
                {children}
              </a>
            </SourceHoverCard>
          );
        },
      }}
    />
  );
}

type ChatSourcesProps = {
  sources: ChatSource[];
  // The answer, whose citations choose the sources listed.
  content: string;
  // The answer is complete: Bebert shrugs when it cites nothing.
  done: boolean;
};

/**
 * One badge per excerpt the answer cites, numbered like its "[n]" and "Extrait n". The excerpts given to the model
 * but not cited are left out: an answer that found nothing relevant lists nothing.
 */
export function ChatSources({ sources, content, done }: ChatSourcesProps) {
  const cited = citedSources(content, sources.length);

  if (cited.length === 0) {
    // An answer laid out in blocks (a gallery…) cites nothing and needs no shrug.
    return done && content && !splitBlocks(content, { sourceCount: sources.length }).some((segment) => segment.kind === "block") ? (
      <p className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground">
        <ChatBebert expression="shrug" size={24} animated={false} className="shrink-0" />
        Aucune source citée
      </p>
    ) : null;
  }

  return (
    <motion.ul
      aria-label="Sources"
      className="mt-3 flex flex-wrap gap-1.5"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      {cited.map((number) => {
        const source = sources[number - 1]!;
        return (
          <li key={number}>
            <SourceHoverCard source={source} number={number}>
              <Badge variant="outline" asChild>
                <a href={sourceHref(source)} target="_blank" rel="noopener noreferrer">
                  {number} · {shortName(source.documentName)}
                </a>
              </Badge>
            </SourceHoverCard>
          </li>
        );
      })}
    </motion.ul>
  );
}
