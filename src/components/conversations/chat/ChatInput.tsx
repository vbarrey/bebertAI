"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square } from "lucide-react";
import { toast } from "sonner";

import { updateConversationModel } from "@/lib/mutations/conversation";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";

import { AIModelSelector } from "./AIModelSelector";
import { AttachButton, AttachmentTray, type PendingFile } from "./ChatAttachments";
import type { ChatProviderOption } from "@/lib/queries/chat-models";
import {
  attachmentKind,
  availableDestinations,
  firstCompatibleModel,
  unreadableAttachments,
  type AttachmentDestination,
  type AttachmentKind,
} from "@/lib/chat/attachments";

type Props = {
  conversationId: string;
  // False when the server refused the files: the question stays in the input.
  onSendMessage: (message: string) => Promise<boolean>;
  onStop: () => void;
  isStreaming: boolean;
  providersModels: ChatProviderOption[];
  initialModel: { providerId: string; modelName: string };
  // The model can only be picked before the first message.
  modelLocked: boolean;
  files: PendingFile[];
  onFiles: (files: File[]) => void;
  onRemoveFile: (key: string) => void;
  uploadProgress: number | null;
  filesError: string | null;
  inProject: boolean;
  destination: AttachmentDestination;
  onDestinationChange: (destination: AttachmentDestination) => void;
};

export function ChatInput({
  conversationId,
  onSendMessage,
  onStop,
  isStreaming,
  providersModels,
  initialModel,
  modelLocked,
  files,
  onFiles,
  onRemoveFile,
  uploadProgress,
  filesError,
  inProject,
  destination,
  onDestinationChange,
}: Props) {
  const [providerId, setProviderId] = useState(initialModel.providerId);

  const [modelName, setModelName] = useState(initialModel.modelName);

  const [isUpdatingModel, setIsUpdatingModel] = useState(false);

  const [message, setMessage] = useState("");

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Ready for the next question once the answer ends, and on opening the conversation.
  useEffect(() => {
    if (!isStreaming) textareaRef.current?.focus();
  }, [isStreaming]);

  async function selectModel(
    nextProviderId: string,
    nextModelName: string,
  ) {
    const model = providersModels
      .find((provider) => provider.id === nextProviderId)
      ?.models.find((model) => model.name === nextModelName);

    if (!model) return;

    setIsUpdatingModel(true);

    try {
      await updateConversationModel(conversationId, model.id);

      setProviderId(nextProviderId);
      setModelName(nextModelName);
    } catch {
      toast.error("Impossible de modifier le modèle de la conversation.");
    } finally {
      setIsUpdatingModel(false);
    }
  }

  async function handleProviderChange(nextProviderId: string) {
    const provider = providersModels.find(
      (provider) => provider.id === nextProviderId,
    );

    if (!provider) return;

    const currentModelExists = provider.models.some(
      (model) => model.name === modelName,
    );

    const nextModelName = currentModelExists
      ? modelName
      : provider.models[0]?.name;

    if (!nextModelName) return;

    await selectModel(nextProviderId, nextModelName);
  }

  async function handleModelChange(nextModelName: string) {
    await selectModel(providerId, nextModelName);
  }

  const model = providersModels.find((provider) => provider.id === providerId)?.models.find((model) => model.name === modelName);
  const kinds = [...new Set(files.filter((file) => !file.error).map(({ file }) => attachmentKind(file)))] as AttachmentKind[];
  // A model no longer offered reads no file.
  const unreadable = unreadableAttachments(model ?? { acceptsImages: false, acceptsDocuments: false }, kinds);
  const compatible = unreadable && !modelLocked
    ? firstCompatibleModel(providersModels, kinds)
    : null;

  const canSend = (message.trim() !== "" || kinds.length > 0) && !unreadable && !isStreaming && !isUpdatingModel;

  async function submit() {
    if (!canSend) return;
    if (await onSendMessage(message.trim())) setMessage("");
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-2 px-4 pt-2 pb-4">
      <AttachmentTray
        files={files}
        onRemove={onRemoveFile}
        progress={uploadProgress}
        filesError={filesError}
        destinations={availableDestinations(inProject)}
        destination={destination}
        onDestinationChange={onDestinationChange}
        unreadable={unreadable && `${model?.displayName || modelName} ${unreadable}`}
        compatibleModel={compatible && {
          label: compatible.model.displayName || compatible.model.name,
          select: () => void selectModel(compatible.providerId, compatible.model.name),
        }}
      />

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <InputGroup className="rounded-3xl has-[textarea]:rounded-3xl bg-background px-2 py-1.5 shadow-md dark:bg-input/30">
          <InputGroupAddon align="inline-start" className="self-end pb-0.5 pl-0">
            <AttachButton onFiles={onFiles} />
          </InputGroupAddon>

          <InputGroupTextarea
            ref={textareaRef}
            placeholder="Posez votre question…"
            aria-label="Votre question"
            name="content"
            rows={1}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onPaste={(event) => {
              const pasted = Array.from(event.clipboardData.files);
              if (pasted.length === 0) return;
              event.preventDefault();
              onFiles(pasted);
            }}
            onKeyDown={(event) => {
              // Enter sends, Shift+Enter goes to the line; not while an IME composes a character.
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
            className="max-h-48 min-h-10 px-3 py-2.5 text-base md:text-sm"
          />

          <InputGroupAddon align="inline-end" className="self-end pb-1">
            {isStreaming ? (
              <InputGroupButton
                type="button"
                size="icon-sm"
                variant="default"
                className="size-8 rounded-full"
                onClick={onStop}
                aria-label="Arrêter la réponse"
              >
                <Square className="fill-current" />
              </InputGroupButton>
            ) : (
              <InputGroupButton
                type="submit"
                size="icon-sm"
                variant="signal"
                className="size-8 rounded-full"
                disabled={!canSend}
                aria-label="Envoyer"
              >
                <ArrowUp />
              </InputGroupButton>
            )}
          </InputGroupAddon>
        </InputGroup>
      </form>

      <div className="flex items-center justify-between gap-2 px-2">
        <AIModelSelector
          providerId={providerId}
          modelName={modelName}
          providers={providersModels}
          disabled={isStreaming || isUpdatingModel}
          locked={modelLocked}
          onProviderChange={handleProviderChange}
          onModelChange={handleModelChange}
        />

        <p className="hidden text-xs text-muted-foreground sm:block">
          Entrée pour envoyer, Maj+Entrée pour aller à la ligne
        </p>
      </div>
    </div>
  );
}
