import { MessageRole, MessageStatus } from "@prisma/client";

import { createMessage, setProvisionalTitle, updateMessage } from "../../mutations/message";
import { getConversationMessages } from "../../queries/message";
import { generateAssistantResponse } from "./engine";
import { ChatSource, ChatStreamEvent } from "../types";
import { userErrorMessage } from "./error-message";
import { saveAttachments, type Destination } from "../../attachments/attachments";
import type { PreparedAttachment } from "../../attachments/prepare";

type StreamConversationInput = {
    conversationId: string;
    // Its owner: their pipeline and their collection.
    userId: string;
    message: string;
    // Shown the detail of a setup error; a user is told to warn the admin.
    admin: boolean;
    // Checked by the route (formats, limits, model capabilities, project).
    files?: PreparedAttachment[];
    destination?: Destination;
    projectId?: string | null;
};

/**
 * Streams a conversation: progress steps, then the answer content.
 * @param input 
 * @returns AsyncGenerator<ChatStreamEvent>
 */
export async function* streamConversation({ conversationId, userId, message, admin, files = [], destination = "conversation", projectId = null }: StreamConversationInput): AsyncGenerator<ChatStreamEvent> {
    // Create USER message
    const userMessage = await createMessage({
        conversationId: conversationId, 
        role: MessageRole.USER, 
        content: message, 
        status: MessageStatus.COMPLETED
    });

    if (files.length > 0) {
        yield { type: "attachments", attachments: await saveAttachments({ messageId: userMessage.id, userId, files, destination, projectId }) };
    }

    // Files sent without text: their names title the conversation and are searched.
    const question = message.trim() || files.map((file) => file.name).join(", ");
    await setProvisionalTitle(conversationId, question);

    // Read before the empty ASSISTANT message exists so it never ends up in the prompt.
    const history = await getConversationMessages(conversationId);

    let generatedContent = "";
    let sources: ChatSource[] | undefined;

    // Create ASSISTANT message
    const assistantMessage = await createMessage({
        conversationId: conversationId, 
        role: MessageRole.ASSISTANT, 
        content: generatedContent, 
        status: MessageStatus.PENDING
    });

    // Neither completed nor failed: the client went away (answer stopped by the user), the generator was returned.
    let status: MessageStatus = MessageStatus.CANCELLED;

    try {
        // Stream assistant response
        for await (const event of generateAssistantResponse({ conversationId, userId, message: question, history })) {
            // Yield the event to the caller; the answer and its sources are saved, steps are transient.
            yield event;

            if (event.type === "content") {
                generatedContent += event.content;
            } else if (event.type === "content_reset") {
                // Only the text of the final turn is the answer.
                generatedContent = "";
            } else if (event.type === "sources") {
                sources = event.sources;
            }
        }

        status = MessageStatus.COMPLETED;
    } catch (error) {
        status = MessageStatus.FAILED;
        console.error(`Assistant response failed for conversation ${conversationId}:`, error);
        // Told in the stream: a thrown error would only cut the connection.
        yield { type: "error", message: userErrorMessage(error, admin) };
    } finally {
        // Single write once the generation ends instead of one write per token
        await updateMessage({
            messageId: assistantMessage.id,
            content: generatedContent,
            status,
            sources,
        });
    }
}