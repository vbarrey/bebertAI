"use client";

import { MessageRole, MessageStatus } from "@prisma/client";
import { MotionConfig } from "motion/react";
import { toast } from "sonner";

import type { ChatMessage } from "@/types/chat";
import type { ChatStreamEvent } from "@/lib/ai/types";
import { attachmentErrors, type AttachmentDestination } from "@/lib/chat/attachments";

import { generateConversationTitle, removeLastExchange } from "@/lib/mutations/conversation";
import { provisionalTitle } from "@/lib/ai/chat/title";

import { ChatInput } from "./ChatInput";
import { DropOverlay, type PendingFile } from "./ChatAttachments";
import { ConversationTitle } from "./ConversationTitle";
import { MessageList } from "./MessageList";
import { takePendingQuestion } from "./pending-question";

import { useEffect, useRef, useState, type DragEvent } from "react";
import { useRouter } from "next/navigation";
import type { ChatProviderOption } from "@/lib/queries/chat-models";

type ChatProps = {
  conversationId: string;
  title: string | null;
  messages: ChatMessage[];
  providersModels: ChatProviderOption[];
  initialModel: { providerId: string; modelName: string };
  // No document indexed: the answers have no source to rely on.
  hasIndexedDocuments: boolean;
  // The conversation belongs to a project: its files can go to it.
  inProject: boolean;
};

// The server refused the question before answering: nothing was saved (docs/chat-attachments.md).
class ChatRefusal extends Error {
  constructor(message: string, readonly files: { fichier: string; erreur: string }[] = []) {
    super(message);
  }
}

/**
 * Sends the question with its files, XMLHttpRequest rather than fetch: it tells how much is sent. Resolves with the
 * answer's text as it arrives once the server accepted the question, rejects with a ChatRefusal when it refused it.
 */
function postWithFiles(body: FormData, signal: AbortSignal, onProgress: (progress: number) => void): Promise<ReadableStream<string>> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    let read = 0;
    let output!: ReadableStreamDefaultController<string>;
    const answer = new ReadableStream<string>({ start: (controller) => { output = controller; } });
    const flush = () => {
      output.enqueue(request.responseText.slice(read));
      read = request.responseText.length;
    };

    request.open("POST", "/api/chat");
    request.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
    request.onreadystatechange = () => {
      if (request.readyState === XMLHttpRequest.HEADERS_RECEIVED && request.status === 200) resolve(answer);
    };
    request.onprogress = () => request.status === 200 && flush();
    request.onload = () => {
      if (request.status === 200) {
        flush();
        output.close();
        return;
      }
      let refusal: { error?: string; fichiers?: { fichier: string; erreur: string }[] } = {};
      try {
        refusal = JSON.parse(request.responseText);
      } catch {
        // Not the JSON of a refusal: a proxy's page, say.
      }
      const fallback = request.status === 413 ? "Les fichiers dépassent 51 Mo au total." : "L'envoi a échoué.";
      reject(new ChatRefusal(refusal.error ?? fallback, refusal.fichiers));
    };
    request.onerror = () => {
      const error = new Error("Connexion au serveur perdue.");
      reject(error);
      output.error(error);
    };
    signal.addEventListener("abort", () => {
      request.abort();
      reject(signal.reason);
      output.error(signal.reason);
    });
    request.send(body);
  });
}

const draggedFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

export function Chat({ conversationId, title: initialTitle, messages, providersModels, initialModel, hasIndexedDocuments, inProject }: ChatProps) {
  const [chatMessages, setChatMessages] = useState(messages);
  const [isStreaming, setIsStreaming] = useState(false);
  const [title, setTitle] = useState(initialTitle);
  const router = useRouter();
  // Stops the answer being generated: the request is aborted and the server keeps the answer as far as it went.
  const abortRef = useRef<AbortController | null>(null);
  const [files, setFiles] = useState<PendingFile[]>([]);
  // Where the files go, kept for the next questions of the conversation.
  const [destination, setDestination] = useState<AttachmentDestination>("conversation");
  // Share of the question and its files sent, while they are.
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  // Why the server refused the files as a whole (over 22 Mo once prepared): under them until they change.
  const [filesError, setFilesError] = useState<string | null>(null);

  function updateLastMessage(update: (message: ChatMessage) => ChatMessage) {
    setChatMessages((previous) => [...previous.slice(0, -1), update(previous[previous.length - 1])]);
  }

  function addFiles(added: File[]) {
    setFilesError(null);
    setFiles((previous) => {
      const errors = attachmentErrors(added, previous.filter((file) => !file.error).length);
      return [...previous, ...added.map((file, index) => ({ key: crypto.randomUUID(), file, error: errors[index] ?? undefined }))];
    });
  }

  // Each file the server refused shows its reason; the reason of the whole request when it names none of them.
  function showRefusal(refusal: ChatRefusal) {
    const reasons = new Map(refusal.files.map(({ fichier, erreur }) => [fichier, erreur]));
    if (!files.some(({ file }) => reasons.has(file.name))) setFilesError(refusal.message);
    setFiles((previous) => previous.map((pending) => reasons.has(pending.file.name)
      ? { ...pending, error: `${pending.file.name} : ${reasons.get(pending.file.name)}` }
      : pending));
  }

  /**
   * Asks the question after the given messages: the current ones, or fewer when an answer is asked again. With the
   * files joined, true once the server took them, false when it refused them; without, true at once.
   */
  async function send(message: string, previousMessages: ChatMessage[], withFiles = false): Promise<boolean> {
    const abort = new AbortController();
    abortRef.current = abort;
    setIsStreaming(true);

    const sentFiles = withFiles ? files.filter((file) => !file.error) : [];
    const sent = sentFiles.map(({ file }) => file);
    let answer: ReadableStream<string> | undefined;

    // The question shows once the server took its files: until then, they show how much is sent.
    if (sent.length > 0) {
      const body = new FormData();
      body.set("conversationId", conversationId);
      body.set("message", message);
      body.set("destination", destination);
      for (const file of sent) body.append("files", file);

      setFilesError(null);
      setUploadProgress(0);
      try {
        answer = await postWithFiles(body, abort.signal, setUploadProgress);
      } catch (caught) {
        abortRef.current = null;
        setIsStreaming(false);
        if (caught instanceof ChatRefusal) showRefusal(caught);
        else if (!abort.signal.aborted) toast.error(caught instanceof Error ? caught.message : "L'envoi a échoué.");
        return false;
      } finally {
        setUploadProgress(null);
      }
      // Only those sent: files joined while they were sent stay for the next question.
      const sentKeys = new Set(sentFiles.map((file) => file.key));
      setFiles((previous) => previous.filter((file) => !sentKeys.has(file.key)));
    }

    void readAnswer(message, previousMessages, abort, answer);
    return true;
  }

  async function readAnswer(message: string, previousMessages: ChatMessage[], abort: AbortController, answer?: ReadableStream<string>) {
    const isFirstExchange = previousMessages.length === 0;
    // Same as the server sets: shown right away, a title given by hand stays.
    if (title === null) setTitle(provisionalTitle(message));

    setChatMessages([
      ...previousMessages,
      {
        id: crypto.randomUUID(),
        role: MessageRole.USER,
        content: message,
        status: MessageStatus.COMPLETED,
        createdAt: new Date(),
      },
      {
        id: crypto.randomUUID(),
        role: MessageRole.ASSISTANT,
        content: "",
        status: MessageStatus.PENDING,
        createdAt: new Date(),
        step: { key: "ANALYZING" },
      },
    ]);

    let status: MessageStatus = MessageStatus.FAILED;
    let error: string | undefined;

    try {
      if (!answer) {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            conversationId,
            message
          }),
          signal: abort.signal,
        });

        if (!response.ok || !response.body) {
          throw new Error(`Chat request failed with status ${response.status}`);
        }
        answer = response.body.pipeThrough(new TextDecoderStream());
      }

      const reader = answer.getReader();

      let bufferedContent = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        bufferedContent += value;
        const lines = bufferedContent.split("\n");
        bufferedContent = lines.pop() || "";

        for (const line of lines) {
          if (line.trim() === "") continue;
          try {
            const event: ChatStreamEvent = JSON.parse(line);

            if (event.type === "error") {
              error = event.message;
              continue;
            }

            // The first event, for the question just shown.
            if (event.type === "attachments") {
              setChatMessages((previous) => previous.map((message, index) =>
                index === previous.length - 2 ? { ...message, attachments: event.attachments } : message));
              continue;
            }

            updateLastMessage((last) =>
              event.type === "step" ? { ...last, step: event.step }
              : event.type === "sources" ? { ...last, sources: event.sources }
              : event.type === "content_reset" ? { ...last, content: "" }
              : { ...last, content: last.content + event.content });
          } catch (error) {
            console.error("Error parsing chunk:", error);
          }
        }
      }

      if (!error) status = MessageStatus.COMPLETED;
    } catch (caught) {
      if (abort.signal.aborted) {
        status = MessageStatus.CANCELLED;
      } else {
        console.error("Chat streaming failed:", caught);
        error = "Le serveur ne répond pas : vérifiez que l'application est démarrée.";
      }
    } finally {
      abortRef.current = null;
      updateLastMessage((last) => ({ ...last, status, error }));
      setIsStreaming(false);
    }

    // The sidebar shows the provisional title set by the stream, and the conversation moved to the top.
    router.refresh();

    // After the first answer, without holding the input: the small model titles the conversation.
    if (isFirstExchange && status === MessageStatus.COMPLETED) {
      generateConversationTitle(conversationId)
        .then((generated) => generated && setTitle(generated))
        .catch((error) => console.warn("Conversation title generation failed:", error));
    }
  };

  // Opened from the home page with a question: asked at once.
  useEffect(() => {
    const question = takePendingQuestion(conversationId);
    // The question comes from outside React (the home page's hand-off) and starts a request: an effect's job.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (question && messages.length === 0) void send(question, []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on opening the conversation.
  }, []);

  // Regenerate or retry: the last question is asked again in place of the last exchange.
  async function askAgain() {
    try {
      const question = await removeLastExchange(conversationId);
      if (question === null) return;
      void send(question, chatMessages.slice(0, -2));
    } catch {
      toast.error("Impossible de relancer la question.");
    }
  }

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="relative flex min-h-0 flex-1 flex-col"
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
          addFiles(Array.from(event.dataTransfer.files));
        }}
      >
        <DropOverlay visible={dragging} />
        <ConversationTitle
          conversationId={conversationId}
          title={title}
          onRename={setTitle}
        />
        <MessageList
          messages={chatMessages}
          isStreaming={isStreaming}
          hasIndexedDocuments={hasIndexedDocuments}
          onAskAgain={askAgain}
        />
        <ChatInput
          conversationId={conversationId}
          onSendMessage={(message) => send(message, chatMessages, true)}
          onStop={() => abortRef.current?.abort()}
          isStreaming={isStreaming}
          providersModels={providersModels}
          initialModel={initialModel}
          modelLocked={chatMessages.length > 0}
          files={files}
          onFiles={addFiles}
          onRemoveFile={(key) => {
            setFilesError(null);
            setFiles((previous) => previous.filter((file) => file.key !== key));
          }}
          filesError={filesError}
          uploadProgress={uploadProgress}
          inProject={inProject}
          destination={destination}
          onDestinationChange={setDestination}
        />
      </div>
    </MotionConfig>
  );
}
