"use client";

import { useEffect, useState, useSyncExternalStore, type DragEvent, type ReactNode } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { Camera, FileText, FolderOpen, Images, Plus, X } from "lucide-react";

import { cn, localId } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TruncatedText } from "@/components/ui/truncated-text";
import {
  ATTACHMENT_ACCEPT,
  DESTINATION_LABELS,
  IMAGE_ACCEPT,
  attachmentErrors,
  attachmentKind,
  firstCompatibleModel,
  unreadableAttachments,
  type AttachmentDestination,
  type AttachmentKind,
} from "@/lib/chat/attachments";
import type { ChatProviderOption } from "@/lib/queries/chat-models";
import type { ChatAttachment } from "@/types/chat";

// A file joined in the input, until the question is sent; refused files stay shown with their error, never sent.
export type PendingFile = { key: string; file: File; error?: string };

/** The files joined with those just added, each of these with its error when it cannot be sent. */
export function addPendingFiles(previous: PendingFile[], added: File[]): PendingFile[] {
  const errors = attachmentErrors(added, previous.filter((file) => !file.error).length);
  return [...previous, ...added.map((file, index) => ({ key: localId(), file, error: errors[index] ?? undefined }))];
}

/**
 * The kinds of files that can be sent, « Mistral ne lit pas les images » when the chosen model cannot read them, and
 * then the first model reading them when the model can still change.
 */
export function checkAttachments(files: PendingFile[], providers: ChatProviderOption[], model: { providerId: string; modelName: string }, canSwitch: boolean) {
  const chosen = providers.find((provider) => provider.id === model.providerId)?.models.find((option) => option.name === model.modelName);
  const kinds = [...new Set(files.filter((file) => !file.error).map(({ file }) => attachmentKind(file)))] as AttachmentKind[];
  // A model no longer offered reads no file.
  const unreadable = unreadableAttachments(chosen ?? { acceptsImages: false, acceptsDocuments: false }, kinds);
  return {
    kinds,
    unreadable: unreadable && `${chosen?.displayName || model.modelName} ${unreadable}`,
    compatible: unreadable && canSwitch ? firstCompatibleModel(providers, kinds) : null,
  };
}

// Same bound as Tailwind's sm: the phone layout below it.
const PHONE = "(max-width: 39.99rem)";
const TOUCH = "(pointer: coarse)";

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

type Source = { title: string; subtitle: string; icon: ReactNode; accept: string; capture?: boolean };

const FILES: Source = { title: "Fichiers de l'appareil", subtitle: "Images, PDF, Word, texte", icon: <FolderOpen />, accept: ATTACHMENT_ACCEPT };
const PHOTO: Source = { title: "Prendre une photo", subtitle: "Sur téléphone et tablette", icon: <Camera />, accept: IMAGE_ACCEPT, capture: true };

const PHONE_SOURCES: Source[] = [
  { ...PHOTO, subtitle: "Appareil photo" },
  { title: "Photos", subtitle: "Galerie du téléphone", icon: <Images />, accept: IMAGE_ACCEPT },
  { ...FILES, title: "Fichiers", subtitle: "PDF, Word, texte, images" },
];

/** A source of the « + » menu: a label around its file input, so the system picker opens from it. */
function SourceEntry({ source, large, onFiles }: { source: Source; large: boolean; onFiles: (files: File[]) => void }) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-3 rounded-xl px-2 hover:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring",
        large ? "min-h-14" : "py-2",
      )}
    >
      <input
        type="file"
        className="sr-only"
        multiple={!source.capture}
        accept={source.accept}
        capture={source.capture ? "environment" : undefined}
        onChange={(event) => {
          onFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <span className={cn("flex shrink-0 items-center justify-center rounded-lg bg-border [&_svg]:size-4", large ? "size-10" : "size-8")} aria-hidden>
        {source.icon}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-sm font-medium">{source.title}</span>
        <span className="text-xs text-muted-foreground">{source.subtitle}</span>
      </span>
    </label>
  );
}

/** The « + » of the input: a menu of sources on a computer, a bottom sheet on a phone. */
export function AttachButton({ onFiles }: { onFiles: (files: File[]) => void }) {
  const [open, setOpen] = useState(false);
  const phone = useMediaQuery(PHONE);
  const touch = useMediaQuery(TOUCH);

  function pick(files: File[]) {
    setOpen(false);
    if (files.length > 0) onFiles(files);
  }

  const trigger = (
    <button
      type="button"
      aria-label="Joindre des fichiers"
      // Same size and shape as the send button across the bar, a quiet fill: part of the bar, not a second one.
      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-foreground outline-none hover:bg-border focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Plus className="size-4" aria-hidden />
    </button>
  );

  if (phone) {
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="top-auto bottom-0 left-0 max-w-full translate-x-0 translate-y-0 gap-2 rounded-t-3xl rounded-b-none px-4 pt-2 pb-6 data-open:slide-in-from-bottom data-open:zoom-in-100 motion-reduce:animate-none"
        >
          <span className="mx-auto mb-2 h-1 w-10 rounded-full bg-input" aria-hidden />
          <DialogTitle className="font-heading text-base font-semibold">Joindre depuis</DialogTitle>
          {PHONE_SOURCES.map((source) => (
            <SourceEntry key={source.title} source={source} large onFiles={pick} />
          ))}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-80 gap-1 rounded-2xl p-2 shadow-lg ring-border motion-reduce:animate-none">
        <SourceEntry source={FILES} large={false} onFiles={pick} />
        {touch && <SourceEntry source={PHOTO} large={false} onFiles={pick} />}
        <p className="px-2 pt-1 text-xs text-muted-foreground">Ou glissez-déposez, ou collez (Ctrl+V) dans la barre</p>
      </PopoverContent>
    </Popover>
  );
}

/** An image's preview from the file itself, before it is sent. */
function LocalPreview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    // The URL is made and freed with the file it shows: an effect's job.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return url ? <Thumbnail src={url} /> : null;
}

/** An image filling its box, the document icon instead when it does not load (corrupt file, gone from the server). */
function Thumbnail({ src }: { src: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <FileText className="size-6 text-muted-foreground" aria-hidden />;
  // eslint-disable-next-line @next/next/no-img-element -- a local blob or a private file of the app, not for next/image.
  return <img src={src} alt="" className="size-full object-cover" onError={() => setBroken(true)} />;
}

type TrayProps = {
  files: PendingFile[];
  onRemove: (key: string) => void;
  // Share of the request sent, while the question goes with its files.
  progress: number | null;
  // The server's refusal of the files as a whole, none of them named.
  filesError: string | null;
  destinations: AttachmentDestination[];
  destination: AttachmentDestination;
  onDestinationChange: (destination: AttachmentDestination) => void;
  // « Mistral ne lit pas les images », when the model cannot read the files joined.
  unreadable: string | null;
  // The first model reading them, offered while the conversation's model can change.
  compatibleModel: { label: string; select: () => void } | null;
};

/** Above the input: where the files go, their thumbnails, and why they cannot be sent. */
export function AttachmentTray({ files, onRemove, progress, filesError, destinations, destination, onDestinationChange, unreadable, compatibleModel }: TrayProps) {
  if (files.length === 0) return null;
  const errors = files.filter((file) => file.error);

  return (
    <div className="flex flex-col gap-2 px-1">
      <fieldset
        disabled={!!unreadable || progress !== null}
        className={cn("flex flex-col items-stretch gap-1.5 sm:flex-row sm:items-center sm:gap-2", unreadable && "opacity-60")}
      >
        <span id="attachment-destination" className="sr-only text-xs text-muted-foreground sm:not-sr-only">Pour</span>
        <div
          role="radiogroup"
          aria-labelledby="attachment-destination"
          className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-[14px] bg-muted p-0.5 sm:flex sm:rounded-full"
        >
          {destinations.map((option) => (
            <label
              key={option}
              className={cn(
                "flex h-11 cursor-pointer items-center justify-center rounded-[11px] px-2.5 text-center text-xs leading-tight font-medium text-muted-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-not-allowed sm:h-6 sm:rounded-full",
                // The files cannot go anywhere: no destination looks chosen.
                !unreadable && "has-checked:bg-primary has-checked:text-primary-foreground",
              )}
            >
              <input
                type="radio"
                name="attachment-destination"
                className="sr-only"
                value={option}
                checked={destination === option}
                onChange={() => onDestinationChange(option)}
              />
              {DESTINATION_LABELS[option]}
            </label>
          ))}
        </div>
        <span className="text-center text-xs text-muted-foreground sm:text-[11px]">Toujours envoyés à Bebert avec le message</span>
      </fieldset>

      {unreadable && (
        <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:border-0 sm:bg-transparent sm:p-0 sm:text-xs">
          <p className="sm:mr-auto">{unreadable}</p>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <Button asChild variant="outline" className="h-11 rounded-xl whitespace-normal leading-tight sm:h-7 sm:rounded-full">
              <Link href="/knowledgebase">
                <span className="sm:hidden">Indexer dans la base</span>
                <span className="hidden sm:inline">Les indexer depuis la Base de connaissance</span>
              </Link>
            </Button>
            {compatibleModel && (
              <Button type="button" className="h-11 rounded-xl whitespace-normal leading-tight sm:h-7 sm:rounded-full" onClick={compatibleModel.select}>
                <span className="sm:hidden">Changer de modèle</span>
                <span className="hidden sm:inline">{`Passer à ${compatibleModel.label}`}</span>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* On a phone the thumbnails come first, the destination right above the input. */}
      <div className="flex flex-col gap-2 max-sm:order-first">
        <ul className={cn("flex flex-wrap gap-2", unreadable && "opacity-50")} aria-label="Fichiers joints">
          <AnimatePresence initial={false}>
            {files.map(({ key, file, error }) => (
              <motion.li
                key={key}
                layout
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                transition={{ duration: 0.15 }}
                className={cn(
                  "relative flex size-16 flex-col overflow-hidden rounded-xl border bg-muted sm:size-[72px]",
                  error ? "border-destructive" : "border-border",
                )}
              >
                <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
                  {!error && file.type.startsWith("image/") ? <LocalPreview file={file} /> : <FileText className="size-6" aria-hidden />}
                </div>
                <TruncatedText className={cn("bg-card px-1.5 py-0.5 text-[10px]", error && "text-destructive")}>{file.name}</TruncatedText>
                {progress !== null && !error && (
                  <span className="absolute inset-0 flex items-center justify-center bg-background/80 text-[10px] font-medium">
                    {`Envoi… ${Math.round(progress * 100)} %`}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Retirer ${file.name}`}
                  disabled={progress !== null}
                  onClick={() => onRemove(key)}
                  className="absolute top-1 right-1 flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:hidden sm:size-5"
                >
                  <X className="size-3.5 sm:size-3" aria-hidden />
                </button>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>

        {errors.map((file) => (
          <p key={file.key} role="alert" className="text-xs text-destructive">{file.error}</p>
        ))}
        {filesError && <p role="alert" className="text-xs text-destructive">{filesError}</p>}
      </div>
    </div>
  );
}

const draggedFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

/** Where files can be dropped: shows so while they are dragged over it. */
export function FileDropZone({ onFiles, className, children }: { onFiles: (files: File[]) => void; className?: string; children: ReactNode }) {
  const [dragging, setDragging] = useState(false);

  return (
    <div
      className={cn("relative", className)}
      onDragEnter={(event) => {
        if (!draggedFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (draggedFiles(event)) event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!draggedFiles(event)) return;
        event.preventDefault();
        setDragging(false);
        onFiles(Array.from(event.dataTransfer.files));
      }}
    >
      <DropOverlay visible={dragging} />
      {children}
    </div>
  );
}

function DropOverlay({ visible }: { visible: boolean }) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-1 rounded-3xl border-2 border-dashed border-primary bg-[color-mix(in_oklab,var(--signal)_20%,var(--background))] text-center"
        >
          <p className="font-heading text-lg font-semibold">Déposez vos fichiers ici</p>
          <p className="text-sm text-muted-foreground">Ils accompagnent votre prochaine question</p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** The files of a question in its bubble: an image opens in full, a document shows its name and type. */
export function MessageAttachments({ attachments }: { attachments: ChatAttachment[] }) {
  return (
    <ul className="flex flex-wrap justify-end gap-2" aria-label="Fichiers joints">
      {attachments.map((attachment) => (
        <li key={attachment.id}>
          {attachment.kind === "image" ? (
            <Dialog>
              <DialogTrigger asChild>
                <button
                  type="button"
                  aria-label={`Agrandir ${attachment.name}`}
                  className="flex size-24 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Thumbnail src={attachment.url} />
                </button>
              </DialogTrigger>
              <DialogContent className="max-h-[90vh] gap-2 sm:max-w-3xl" aria-describedby={undefined}>
                <DialogTitle className="pr-8"><TruncatedText>{attachment.name}</TruncatedText></DialogTitle>
                {/* eslint-disable-next-line @next/next/no-img-element -- same file, full size. */}
                <img src={attachment.url} alt={attachment.name} className="max-h-[80vh] w-full rounded-lg object-contain" />
              </DialogContent>
            </Dialog>
          ) : (
            <a
              href={attachment.url}
              className="flex w-56 items-center gap-2 rounded-xl border border-border bg-card p-2 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted" aria-hidden>
                <FileText className="size-4" />
              </span>
              <span className="flex min-w-0 flex-col">
                <TruncatedText className="text-sm font-medium">{attachment.name}</TruncatedText>
                <span className="text-xs text-muted-foreground">{documentType(attachment)}</span>
              </span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

function documentType({ mime, pages }: ChatAttachment): string {
  if (mime === "application/pdf") return pages ? `PDF · ${pages} page${pages > 1 ? "s" : ""}` : "PDF";
  return mime === "text/plain" ? "Texte" : "Word";
}
