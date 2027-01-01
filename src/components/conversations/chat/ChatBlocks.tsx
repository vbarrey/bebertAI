"use client";

import { useState } from "react";
import { motion } from "motion/react";
import { ExternalLink, FileText } from "lucide-react";

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { TruncatedText } from "@/components/ui/truncated-text";
import { documentHref, type Block, type BlockOf } from "@/lib/ai/blocks";

// The blocks of an answer (lib/ai/blocks.ts). Their text is rendered as text, their documents only ever as links
// and images of the owner-only route built from an id: a foreign id is a 404, never a model-written URL.

function BlockTitle({ title }: { title?: string }) {
  return title ? <p className="mb-2 font-heading text-sm font-semibold">{title}</p> : null;
}

function DocumentLink({ documentId, page, children = "Voir le document" }: { documentId: string; page?: number; children?: string }) {
  return (
    <a
      href={documentHref(documentId, page)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-sm underline decoration-dotted underline-offset-4 hover:text-primary"
    >
      <ExternalLink className="size-3.5 shrink-0" aria-hidden />
      {children}{page ? ` (p. ${page})` : ""}
    </a>
  );
}

/** A square thumbnail of an image document; its file icon when it does not load (not an image, not the user's). */
function Thumbnail({ documentId, alt }: { documentId: string; alt: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <FileText className="size-6 text-muted-foreground" aria-label={alt} />;
  // eslint-disable-next-line @next/next/no-img-element -- a private file of the app, not for next/image.
  return <img src={documentHref(documentId)} alt={alt} loading="lazy" className="size-full object-cover" onError={() => setBroken(true)} />;
}

/** A thumbnail that opens the image in full, with its caption and a link to the document. */
function EnlargeableImage({ documentId, caption, className }: { documentId: string; caption: string; className: string }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`Agrandir ${caption}`}
          className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring ${className}`}
        >
          <Thumbnail documentId={documentId} alt={caption} />
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] gap-2 sm:max-w-3xl" aria-describedby={undefined}>
        <DialogTitle className="pr-8"><TruncatedText>{caption}</TruncatedText></DialogTitle>
        {/* eslint-disable-next-line @next/next/no-img-element -- same file, full size. */}
        <img src={documentHref(documentId)} alt={caption} className="max-h-[75vh] w-full rounded-lg object-contain" />
        <DocumentLink documentId={documentId}>Ouvrir le document</DocumentLink>
      </DialogContent>
    </Dialog>
  );
}

function GalleryBlock({ block }: { block: BlockOf<"gallery"> }) {
  return (
    <>
      <BlockTitle title={block.title} />
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" aria-label={block.title ?? "Images"}>
        {block.items.map((item, index) => (
          <li key={index} className="min-w-0">
            <EnlargeableImage documentId={item.documentId} caption={item.caption ?? `Image ${index + 1}`} className="aspect-square w-full" />
            {item.caption && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.caption}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}

function TimelineBlock({ block }: { block: BlockOf<"timeline"> }) {
  return (
    <>
      <BlockTitle title={block.title} />
      <ol className="relative ml-1.5 space-y-4 border-l-2 border-border pl-5" aria-label={block.title ?? "Chronologie"}>
        {block.items.map((item, index) => (
          <li key={index} className="relative">
            <span className="absolute top-1.5 -left-[1.6rem] size-3 rounded-full border-2 border-background bg-signal" aria-hidden />
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{item.date}</p>
            <p className="font-medium">{item.title}</p>
            {item.text && <p className="text-sm text-foreground/80">{item.text}</p>}
            {item.documentId && <DocumentLink documentId={item.documentId} page={item.page} />}
          </li>
        ))}
      </ol>
    </>
  );
}

function DocumentsBlock({ block }: { block: BlockOf<"documents"> }) {
  return (
    <>
      <BlockTitle title={block.title} />
      <ul className="grid gap-2 sm:grid-cols-2" aria-label={block.title ?? "Documents"}>
        {block.items.map((item, index) => (
          <li key={index} className="flex min-w-0 gap-3 rounded-xl border border-border bg-card p-3">
            {item.kind === "image"
              ? <EnlargeableImage documentId={item.documentId} caption={item.name} className="size-16" />
              : (
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted" aria-hidden>
                  <FileText className="size-4" />
                </span>
              )}
            <div className="flex min-w-0 flex-col gap-1">
              <TruncatedText className="text-sm font-medium">{item.name}</TruncatedText>
              {item.excerpt && <p className="line-clamp-3 border-l-2 pl-2 text-sm text-foreground/80">{item.excerpt}</p>}
              <DocumentLink documentId={item.documentId} page={item.page}>Ouvrir</DocumentLink>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** A table scrolling sideways on a phone, its first column kept in view. */
function ComparisonBlock({ block }: { block: BlockOf<"comparison"> }) {
  return (
    <>
      <BlockTitle title={block.title} />
      <div className="w-full overflow-x-auto rounded-lg border" role="region" aria-label={block.title ?? "Comparaison"} tabIndex={0}>
        <table className="w-full border-collapse text-sm">
          <thead className="bg-muted/50">
            <tr>
              <td className="sticky left-0 bg-muted" />
              {block.columns.map((column, index) => (
                <th key={index} scope="col" className="min-w-32 border-b px-3 py-2 text-left font-semibold">{column.label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {block.rows.map((row, index) => (
              <tr key={index}>
                <th scope="row" className="sticky left-0 max-w-32 bg-card px-3 py-2 text-left align-top font-medium">{row.label}</th>
                {row.values.map((value, column) => <td key={column} className="px-3 py-2 align-top">{value}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function ChatBlock({ block }: { block: Block }) {
  return (
    <motion.div
      className="my-4"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      {block.type === "gallery" ? <GalleryBlock block={block} />
        : block.type === "timeline" ? <TimelineBlock block={block} />
        : block.type === "documents" ? <DocumentsBlock block={block} />
        : <ComparisonBlock block={block} />}
    </motion.div>
  );
}

/** A block still being written while the answer streams: no raw JSON. */
export function PendingBlock() {
  return <p className="chat-progress-shimmer my-4 text-sm text-muted-foreground" role="status">Mise en page…</p>;
}
