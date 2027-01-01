"use client";

import { useEffect, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { CircleHelp, ExternalLink, FileText, Info, Quote, TriangleAlert } from "lucide-react";

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { TruncatedText } from "@/components/ui/truncated-text";
import { documentHref, pageHref, thumbnailHref, type Block, type BlockOf } from "@/lib/ai/blocks";
import type { ChatSource } from "@/lib/ai/types";

// The blocks of an answer (lib/ai/blocks.ts). Their text is rendered as text, their documents only ever as links
// and images of the owner-only route built from an id: a foreign id is a 404, never a model-written URL.

type Box = NonNullable<BlockOf<"page_zoom">["box"]>;

const LINK = "inline-flex items-center gap-1 text-sm underline decoration-dotted underline-offset-4 hover:text-primary";
const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-ring";

function BlockTitle({ title }: { title?: string }) {
  return title ? <p className="mb-2 font-heading text-sm font-semibold">{title}</p> : null;
}

function DocumentLink({ documentId, page, children = "Voir le document" }: { documentId: string; page?: number; children?: string }) {
  return (
    <a href={documentHref(documentId, page)} target="_blank" rel="noopener noreferrer" className={LINK}>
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
  return <img src={thumbnailHref(documentId)} alt={alt} loading="lazy" className="size-full object-cover" onError={() => setBroken(true)} />;
}

/** A rendered PDF page as a thumbnail; the file icon when it does not load. */
function PageThumbnail({ documentId, page, alt }: { documentId: string; page: number; alt: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <FileText className="size-6 text-muted-foreground" aria-label={alt} />;
  // eslint-disable-next-line @next/next/no-img-element -- a private file of the app, not for next/image.
  return <img src={pageHref(documentId, page)} alt={alt} loading="lazy" className="size-full object-cover object-top" onError={() => setBroken(true)} />;
}

/** An image with an area outlined in signal yellow, the rest dimmed. */
function BoxedImage({ src, alt, box, className, onError }: { src: string; alt: string; box: Box; className: string; onError?: () => void }) {
  return (
    <span className="relative block w-fit overflow-hidden">
      {/* eslint-disable-next-line @next/next/no-img-element -- a private file of the app, not for next/image. */}
      <img src={src} alt={alt} loading="lazy" className={`block max-w-full ${className}`} onError={onError} />
      <span
        aria-hidden
        className="absolute rounded-sm border-2 border-signal shadow-[0_0_0_9999px_rgb(0_0_0/0.35)]"
        style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` }}
      />
    </span>
  );
}

/** A thumbnail (or `children`) that opens the image in full, its box outlined, with its caption and a link to the document. */
function EnlargeableImage({ documentId, src = pageHref(documentId), page, caption, className, box, children }: {
  documentId: string;
  // The image shown: page 1 (the image itself for an image document) by default.
  src?: string;
  page?: number;
  caption: string;
  className: string;
  box?: Box;
  children?: ReactNode;
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`Agrandir ${caption}`}
          className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted transition-opacity hover:opacity-90 ${FOCUS} ${className}`}
        >
          {children ?? <Thumbnail documentId={documentId} alt={caption} />}
        </button>
      </DialogTrigger>
      {/* One column no wider than the dialog: a grid item is as wide as its image otherwise, and overflows a phone. */}
      <DialogContent className="max-h-[90vh] grid-cols-[minmax(0,1fr)] gap-2 sm:max-w-3xl" aria-describedby={undefined}>
        <DialogTitle className="min-w-0 pr-8"><TruncatedText>{caption}</TruncatedText></DialogTitle>
        {box
          ? <div className="flex min-w-0 justify-center"><BoxedImage src={src} alt={caption} box={box} className="max-h-[75vh] rounded-lg" /></div>
          // eslint-disable-next-line @next/next/no-img-element -- same file, full size.
          : <img src={src} alt={caption} className="mx-auto block h-auto max-h-[75vh] w-auto max-w-full min-w-0 rounded-lg" />}
        <DocumentLink documentId={documentId} page={page}>Ouvrir le document</DocumentLink>
      </DialogContent>
    </Dialog>
  );
}

function DocumentCard({ documentId, name, page }: { documentId: string; name: string; page?: number }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted" aria-hidden>
        <FileText className="size-4" />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <TruncatedText className="text-sm font-medium">{name}</TruncatedText>
        <DocumentLink documentId={documentId} page={page}>Ouvrir</DocumentLink>
      </div>
    </div>
  );
}

/**
 * A page of a document (a PDF page, an image), enlargeable, its box outlined, with its caption. A page the server
 * cannot show (a Word file, a page after the last) is a card linking to the document instead.
 */
function PageFigure({ documentId, page = 1, caption, box }: { documentId: string; page?: number; caption?: string; box?: Box }) {
  const [broken, setBroken] = useState(false);
  const alt = caption ?? `Page ${page} du document`;
  if (broken) return <DocumentCard documentId={documentId} name={caption ?? "Document"} page={page} />;
  const src = pageHref(documentId, page);

  return (
    <figure className="min-w-0">
      <EnlargeableImage documentId={documentId} src={src} page={page} caption={alt} box={box} className="w-full">
        {box
          ? <BoxedImage src={src} alt={`${alt} (zone encadrée)`} box={box} className="max-h-96" onError={() => setBroken(true)} />
          // eslint-disable-next-line @next/next/no-img-element -- a private file of the app, not for next/image.
          : <img src={src} alt={alt} loading="lazy" className="max-h-96 max-w-full" onError={() => setBroken(true)} />}
      </EnlargeableImage>
      {caption && <figcaption className="mt-1 text-sm text-muted-foreground">{caption}</figcaption>}
    </figure>
  );
}

type Zone = { page: number; box: Box | null };

/**
 * The page of a cited excerpt, shown at once; its zone outlined when the server finds it (an image may take it a few
 * seconds to read), the page alone when it does not.
 */
function SourcePage({ source, caption, quote }: { source: ChatSource; caption?: string; quote?: string }) {
  const [zone, setZone] = useState<Zone | null>(null);

  useEffect(() => {
    let cancelled = false;
    // The quoted passage when the answer names one: outlined rather than the whole excerpt.
    fetch(`/api/chunks/${encodeURIComponent(source.chunkId)}/zone${quote ? `?text=${encodeURIComponent(quote)}` : ""}`)
      .then((response) => (response.ok ? response.json() as Promise<Zone> : null))
      .catch(() => null)
      .then((value) => { if (!cancelled) setZone(value); });
    return () => { cancelled = true; };
  }, [source.chunkId, quote]);

  return (
    <PageFigure
      documentId={source.documentId}
      page={zone?.page ?? source.pageNumber ?? 1}
      caption={caption ?? `${source.documentName}${source.pageNumber ? ` · p. ${source.pageNumber}` : ""}`}
      box={zone?.box ?? undefined}
    />
  );
}

type PageRef = { source?: number; quote?: string; documentId?: string; page?: number; caption?: string; box?: Box };

/** A page of a block: a cited excerpt's (its number, checked against the sources by splitBlocks) or a document's. */
function RefPage({ pageRef, sources, caption = pageRef.caption }: { pageRef: PageRef; sources: ChatSource[]; caption?: string }) {
  const source = pageRef.source ? sources[pageRef.source - 1] : undefined;
  if (source) return <SourcePage source={source} caption={caption} quote={pageRef.quote} />;
  return pageRef.documentId ? <PageFigure documentId={pageRef.documentId} page={pageRef.page} caption={caption} box={pageRef.box} /> : null;
}

function GalleryBlock({ block }: { block: BlockOf<"gallery"> }) {
  return (
    <>
      <BlockTitle title={block.title} />
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" aria-label={block.title ?? "Images"}>
        {block.items.map((item, index) => (
          <li key={index} className="min-w-0">
            {/* A PDF page: its rendered page, as thumbnail too (the thumbnail route only knows page 1). */}
            <EnlargeableImage
              documentId={item.documentId}
              page={item.page}
              src={item.page ? pageHref(item.documentId, item.page) : undefined}
              caption={item.caption ?? `Image ${index + 1}`}
              className="aspect-[3/4] w-full"
            >
              {item.page && <PageThumbnail documentId={item.documentId} page={item.page} alt={item.caption ?? `Page ${item.page}`} />}
            </EnlargeableImage>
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
      <div className="w-full max-w-full overflow-x-auto rounded-lg border" role="region" aria-label={block.title ?? "Comparaison"} tabIndex={0}>
        <table className="w-full border-collapse text-sm">
          <thead className="bg-muted/50">
            <tr>
              {block.rowHeader
                ? <th scope="col" className="sticky left-0 border-b bg-muted px-3 py-2 text-left font-semibold">{block.rowHeader}</th>
                : <td className="sticky left-0 bg-muted" />}
              {block.columns.map((column, index) => (
                <th key={index} scope="col" className="min-w-24 border-b px-3 py-2 text-left font-semibold">{column.label}</th>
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

function QuoteBlock({ block }: { block: BlockOf<"quote"> }) {
  const source = `${block.name}${block.page ? ` · p. ${block.page}` : ""}`;
  return (
    <figure className="rounded-xl border border-l-4 border-border border-l-signal bg-card p-4">
      <Quote className="mb-1 size-7 fill-signal text-signal" aria-hidden />
      <blockquote className="font-heading text-lg leading-snug">{block.text}</blockquote>
      <figcaption className="mt-3 flex min-w-0 items-center gap-2 text-muted-foreground">
        {block.kind === "image" && <EnlargeableImage documentId={block.documentId} caption={block.name} className="size-10" />}
        <a href={documentHref(block.documentId, block.page)} target="_blank" rel="noopener noreferrer" className={`${LINK} min-w-0`}>
          <ExternalLink className="size-3.5 shrink-0" aria-hidden />
          <TruncatedText>{source}</TruncatedText>
        </a>
      </figcaption>
    </figure>
  );
}

function PageZoomBlock({ block, sources }: { block: BlockOf<"page_zoom">; sources: ChatSource[] }) {
  return <RefPage pageRef={block} sources={sources} />;
}

function initials(name: string): string {
  const words = name.split(/[\s-]+/).filter(Boolean);
  const first = [...(words[0] ?? "")][0] ?? "";
  const last = words.length > 1 ? [...words.at(-1)!][0] : "";
  return `${first}${last}`.toUpperCase();
}

function PeopleBlock({ block }: { block: BlockOf<"people"> }) {
  return (
    <>
      <BlockTitle title={block.title} />
      <ul className="grid gap-2 sm:grid-cols-2" aria-label={block.title ?? "Personnes"}>
        {block.items.map((person, index) => (
          <li key={index} className="flex min-w-0 gap-3 rounded-xl border border-border bg-card p-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-signal font-heading text-sm font-semibold text-signal-foreground" aria-hidden>
              {initials(person.name)}
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="font-medium">{person.name}</p>
              {(person.role || person.unit) && <p className="text-sm text-muted-foreground">{[person.role, person.unit].filter(Boolean).join(" · ")}</p>}
              {person.dates && <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{person.dates}</p>}
              {person.text && <p className="text-sm text-foreground/80">{person.text}</p>}
              {!!person.documents?.length && (
                <ul className="mt-1 flex flex-wrap gap-1.5" aria-label={`Documents sur ${person.name}`}>
                  {person.documents.map((document, documentIndex) => (
                    <li key={documentIndex} className="min-w-0 max-w-full">
                      <a
                        href={documentHref(document.documentId, document.page)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`inline-flex max-w-full items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs transition-colors hover:bg-muted ${FOCUS}`}
                      >
                        <FileText className="size-3 shrink-0" aria-hidden />
                        <TruncatedText>{`${document.name}${document.page ? ` · p. ${document.page}` : ""}`}</TruncatedText>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

const NUMBER = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const COMPACT = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 });
// Series colors: signal yellow, then ink.
const SERIES = ["var(--signal)", "var(--foreground)"];

/** About four round ticks from min to max (min < max). */
function ticks(min: number, max: number): number[] {
  const raw = (max - min) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].find((multiple) => multiple * magnitude >= raw)! * magnitude;
  const result: number[] = [];
  for (let tick = Math.floor(min / step) * step; tick <= max + step / 2; tick += step) result.push(Number(tick.toPrecision(12)));
  return result;
}

/** A plain SVG chart: one axis, few ticks, a title per mark on hover, and the same values in a table for screen readers. */
function ChartBlock({ block }: { block: BlockOf<"chart"> }) {
  const { labels, series } = block;
  const values = series.flatMap((serie) => serie.values);
  // Bars start at zero; a line keeps to its values.
  let min = Math.min(...values, ...(block.kind === "bar" ? [0] : []));
  let max = Math.max(...values, ...(block.kind === "bar" ? [0] : []));
  if (min === max) max = min + 1;
  const yTicks = ticks(min, max);
  min = Math.min(min, yTicks[0]!);
  max = Math.max(max, yTicks.at(-1)!);

  const width = 480, height = 240, left = 44, right = 8, top = 8, bottom = 28;
  const plotWidth = width - left - right, plotHeight = height - top - bottom;
  const band = plotWidth / labels.length;
  const x = (index: number) => left + band * (index + 0.5);
  const y = (value: number) => top + plotHeight * (1 - (value - min) / (max - min));
  const format = (value: number) => `${NUMBER.format(value)}${block.unit ? ` ${block.unit}` : ""}`;
  const tickLabel = (value: number) => (Math.abs(value) >= 10_000 ? COMPACT : NUMBER).format(value);
  const labelEvery = Math.ceil(labels.length / 6);
  const barWidth = Math.max(2, (band * 0.7) / series.length - 2);
  const name = block.title ?? "Graphique";

  return (
    <figure className="min-w-0">
      <BlockTitle title={block.title} />
      {series.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-3 text-xs text-muted-foreground" aria-hidden>
          {series.map((serie, index) => (
            <li key={index} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm" style={{ background: SERIES[index] }} />
              {serie.name}
            </li>
          ))}
        </ul>
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full max-w-xl font-sans"
        role="img"
        aria-label={`${name}${block.unit ? ` (${block.unit})` : ""} : ${series.map((serie) => serie.name).join(", ")}, de ${labels[0]} à ${labels.at(-1)}`}
      >
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke="var(--border)" strokeWidth={tick === 0 ? 1.5 : 1} />
            <text x={left - 6} y={y(tick)} dy="0.32em" textAnchor="end" fontSize={12} fill="var(--muted-foreground)">{tickLabel(tick)}</text>
          </g>
        ))}
        {labels.map((label, index) => index % labelEvery === 0 && (
          <text key={index} x={x(index)} y={height - 8} textAnchor="middle" fontSize={12} fill="var(--muted-foreground)">
            {label.length > 10 ? `${label.slice(0, 9)}…` : label}
          </text>
        ))}
        {block.kind === "bar"
          ? series.map((serie, seriesIndex) => serie.values.map((value, index) => (
            <rect
              key={`${seriesIndex}-${index}`}
              x={x(index) - (series.length * (barWidth + 2)) / 2 + seriesIndex * (barWidth + 2) + 1}
              y={Math.min(y(value), y(0))}
              width={barWidth}
              height={Math.max(1, Math.abs(y(value) - y(0)))}
              rx={2}
              fill={SERIES[seriesIndex]}
            >
              <title>{`${labels[index]} · ${serie.name} : ${format(value)}`}</title>
            </rect>
          )))
          : series.map((serie, seriesIndex) => (
            <g key={seriesIndex}>
              <polyline
                points={serie.values.map((value, index) => `${x(index)},${y(value)}`).join(" ")}
                fill="none"
                stroke={SERIES[seriesIndex]}
                strokeWidth={2}
                strokeLinejoin="round"
              />
              {serie.values.map((value, index) => (
                <circle key={index} cx={x(index)} cy={y(value)} r={4} fill={SERIES[seriesIndex]} stroke="var(--background)" strokeWidth={2}>
                  <title>{`${labels[index]} · ${serie.name} : ${format(value)}`}</title>
                </circle>
              ))}
            </g>
          ))}
      </svg>
      <table className="sr-only">
        <caption>{name}</caption>
        <thead>
          <tr>
            <td />
            {series.map((serie, index) => <th key={index} scope="col">{serie.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {labels.map((label, index) => (
            <tr key={index}>
              <th scope="row">{label}</th>
              {series.map((serie, seriesIndex) => <td key={seriesIndex}>{format(serie.values[index]!)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

const STEP_STATUS = {
  done: { label: "terminée", marker: "border-foreground bg-foreground text-background" },
  current: { label: "en cours", marker: "border-signal bg-card ring-2 ring-signal/40" },
  todo: { label: "à faire", marker: "border-border bg-card text-muted-foreground" },
} as const;

function StepsBlock({ block }: { block: BlockOf<"steps"> }) {
  return (
    <>
      <BlockTitle title={block.title} />
      <ol className="space-y-3" aria-label={block.title ?? "Étapes"}>
        {block.items.map((item, index) => {
          const status = item.status ? STEP_STATUS[item.status] : undefined;
          return (
            <li key={index} className="flex gap-3" aria-current={item.status === "current" ? "step" : undefined}>
              <span
                className={`flex size-7 shrink-0 items-center justify-center rounded-full border-2 font-heading text-xs font-semibold ${status?.marker ?? STEP_STATUS.todo.marker}`}
                aria-hidden
              >
                {index + 1}
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="font-medium">
                  {item.title}
                  {status && <span className="sr-only"> ({status.label})</span>}
                </p>
                {item.text && <p className="text-sm text-foreground/80">{item.text}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}

const CALLOUT_TONE = {
  note: { Icon: Info, label: "Remarque", box: "border-border bg-muted/50" },
  warning: { Icon: TriangleAlert, label: "Attention", box: "border-orange-200 bg-orange-50 text-orange-800 dark:border-orange-900 dark:bg-orange-950 dark:text-orange-200" },
  uncertain: { Icon: CircleHelp, label: "Incertain", box: "border-signal bg-signal/10" },
} as const;

function CalloutBlock({ block }: { block: BlockOf<"callout"> }) {
  const { Icon, label, box } = CALLOUT_TONE[block.tone];
  return (
    <div role="note" aria-label={block.title ?? label} className={`flex gap-3 rounded-xl border p-3 ${box}`}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 text-sm">
        {block.title && <p className="font-semibold">{block.title}</p>}
        <p>{block.text}</p>
      </div>
    </div>
  );
}

/** Questions to ask next, sent like typed ones: only under the last answer, disabled while it streams. */
function SuggestionsBlock({ block, ask }: { block: BlockOf<"suggestions">; ask: Ask }) {
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Questions suggérées">
      {block.items.map((question, index) => (
        <li key={index} className="max-w-full">
          <button
            type="button"
            disabled={ask.disabled}
            onClick={() => ask.send(question)}
            className={`max-w-full rounded-full border border-border bg-card px-3 py-1.5 text-left text-sm transition-colors hover:border-signal hover:bg-signal/10 disabled:pointer-events-none disabled:opacity-50 ${FOCUS}`}
          >
            {question}
          </button>
        </li>
      ))}
    </ul>
  );
}

function ComparePagesBlock({ block, sources }: { block: BlockOf<"compare_pages">; sources: ChatSource[] }) {
  return (
    <>
      <BlockTitle title={block.title} />
      <div className="grid gap-3 sm:grid-cols-2" role="group" aria-label={block.title ?? "Comparaison de pages"}>
        {[block.left, block.right].map((side, index) => <RefPage key={index} pageRef={side} sources={sources} />)}
      </div>
    </>
  );
}

/** Sends a suggested question as the next one of the conversation. */
export type Ask = { send: (question: string) => void; disabled: boolean };

/** `sources`: the excerpts of the answer, that page_zoom and compare_pages show by their number. */
export function ChatBlock({ block, ask, sources = [] }: { block: Block; ask?: Ask; sources?: ChatSource[] }) {
  if (block.type === "suggestions" && !ask) return null;

  return (
    <motion.div
      // Suggestions crowd a phone's answer: from sm up only.
      className={block.type === "suggestions" ? "my-4 hidden sm:block" : "my-4"}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      {block.type === "gallery" ? <GalleryBlock block={block} />
        : block.type === "timeline" ? <TimelineBlock block={block} />
        : block.type === "documents" ? <DocumentsBlock block={block} />
        : block.type === "comparison" ? <ComparisonBlock block={block} />
        : block.type === "quote" ? <QuoteBlock block={block} />
        : block.type === "page_zoom" ? <PageZoomBlock block={block} sources={sources} />
        : block.type === "people" ? <PeopleBlock block={block} />
        : block.type === "chart" ? <ChartBlock block={block} />
        : block.type === "steps" ? <StepsBlock block={block} />
        : block.type === "callout" ? <CalloutBlock block={block} />
        : block.type === "suggestions" ? <SuggestionsBlock block={block} ask={ask!} />
        : <ComparePagesBlock block={block} sources={sources} />}
    </motion.div>
  );
}

/** A block still being written while the answer streams: no raw JSON. */
export function PendingBlock() {
  return <p className="chat-progress-shimmer my-4 text-sm text-muted-foreground" role="status">Mise en page…</p>;
}
