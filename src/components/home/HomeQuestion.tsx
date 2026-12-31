"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowUp, Library } from "lucide-react";
import { toast } from "sonner";

import { startConversation } from "@/lib/mutations/conversation";
import type { ChatProviderOption } from "@/lib/queries/chat-models";
import { AIModelSelector } from "@/components/conversations/chat/AIModelSelector";
import {
  AttachButton,
  AttachmentTray,
  FileDropZone,
  addPendingFiles,
  checkAttachments,
  type PendingFile,
} from "@/components/conversations/chat/ChatAttachments";
import { setPendingQuestion } from "@/components/conversations/chat/pending-question";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TruncatedText } from "@/components/ui/truncated-text";
import { availableDestinations, type AttachmentDestination } from "@/lib/chat/attachments";
import { cn } from "@/lib/utils";

const LIBRARY = "library";

type Props = {
  providersModels: ChatProviderOption[];
  initialModel: { providerId: string; modelName: string };
  projects: { id: string; name: string }[];
  // No document ready yet: nothing to answer from.
  disabled?: boolean;
};

/**
 * The question asked from the home page, with its files: it opens a conversation, in the library or a project, and
 * asks it there.
 */
export function HomeQuestion({ providersModels, initialModel, projects, disabled = false }: Props) {
  const router = useRouter();
  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState(LIBRARY);
  const [model, setModel] = useState(initialModel);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [chosenDestination, setDestination] = useState<AttachmentDestination>("conversation");
  const [pending, startTransition] = useTransition();
  // Left before the conversation was opened: neither taken there nor asked later.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const modelId = providersModels
    .find((provider) => provider.id === model.providerId)
    ?.models.find((option) => option.name === model.modelName)?.id ?? null;
  const projectName = projects.find((project) => project.id === scope)?.name;
  const destinations = availableDestinations(projectName !== undefined);
  // « Ce projet » chosen, then the library searched: the files stay in the conversation.
  const destination = destinations.includes(chosenDestination) ? chosenDestination : "conversation";
  const { kinds, unreadable, compatible } = checkAttachments(files, providersModels, model, true);
  const canSend = !disabled && !pending && (question.trim() !== "" || kinds.length > 0) && !unreadable;

  const addFiles = (added: File[]) => setFiles((previous) => addPendingFiles(previous, added));

  function selectProvider(providerId: string) {
    const provider = providersModels.find((option) => option.id === providerId);
    const modelName = provider?.models.some((option) => option.name === model.modelName)
      ? model.modelName
      : provider?.models[0]?.name;
    if (modelName) setModel({ providerId, modelName });
  }

  function submit() {
    if (!canSend) return;
    const asked = question.trim();

    startTransition(async () => {
      try {
        const conversationId = await startConversation(scope === LIBRARY ? null : scope, modelId);
        if (!mounted.current) return;
        setPendingQuestion(conversationId, { question: asked, files: files.filter((file) => !file.error), destination });
        router.push(`/conversations/${conversationId}`);
      } catch {
        toast.error("Impossible d'ouvrir la conversation.");
      }
    });
  }

  const form = (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className={cn(
        "flex flex-col gap-2.5 rounded-3xl border bg-card p-3.5 pb-2.5 shadow-md transition-colors focus-within:border-ring dark:bg-input/30",
        disabled && "bg-muted shadow-none",
      )}
    >
      <AttachmentTray
        files={files}
        onRemove={(key) => setFiles((previous) => previous.filter((file) => file.key !== key))}
        progress={null}
        filesError={null}
        destinations={destinations}
        destination={destination}
        onDestinationChange={setDestination}
        unreadable={unreadable}
        compatibleModel={compatible && {
          label: compatible.model.displayName || compatible.model.name,
          select: () => setModel({ providerId: compatible.providerId, modelName: compatible.model.name }),
        }}
      />

      <label htmlFor="home-question" className="sr-only">Votre question</label>
      <textarea
        id="home-question"
        rows={disabled ? 1 : 3}
        value={question}
        disabled={disabled}
        onChange={(event) => setQuestion(event.target.value)}
        onPaste={(event) => {
          const pasted = Array.from(event.clipboardData.files);
          if (pasted.length === 0) return;
          event.preventDefault();
          addFiles(pasted);
        }}
        onKeyDown={(event) => {
          // Enter sends, Shift+Enter goes to the line; not while an IME composes a character.
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
        placeholder={disabled
          ? "Posez une question dès que vos premiers documents sont prêts…"
          : "Posez une question, Bebert répond à partir de vos documents, sources à l'appui…"}
        className="max-h-60 resize-none bg-transparent px-1.5 py-1 text-base leading-relaxed outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
      />

      <div className="flex flex-wrap items-center gap-2">
        {!disabled && (
          <>
            <AttachButton onFiles={addFiles} />

            <Select value={scope} onValueChange={setScope}>
              <SelectTrigger aria-label="Chercher dans" size="sm" className="h-8 max-w-56 min-w-0 rounded-full text-xs">
                <Library className="size-3.5 shrink-0" aria-hidden />
                <SelectValue>
                  <TruncatedText>{projectName ?? "Toute ma bibliothèque"}</TruncatedText>
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={LIBRARY}>Toute ma bibliothèque</SelectItem>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    <TruncatedText>{project.name}</TruncatedText>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <AIModelSelector
              providerId={model.providerId}
              modelName={model.modelName}
              providers={providersModels}
              disabled={pending}
              locked={false}
              onProviderChange={selectProvider}
              onModelChange={(modelName) => setModel((current) => ({ ...current, modelName }))}
            />
          </>
        )}

        <Button
          type="submit"
          variant="signal"
          size="icon-lg"
          className="ml-auto size-10 rounded-full"
          disabled={!canSend}
          aria-label="Envoyer la question"
        >
          <ArrowUp className="size-5" />
        </Button>
      </div>
    </form>
  );

  return disabled ? form : <FileDropZone onFiles={addFiles}>{form}</FileDropZone>;
}
