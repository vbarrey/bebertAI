import { NextResponse } from "next/server";

import { streamConversation } from "@/lib/ai/chat/stream";
import { generatorToHttpStream } from "@/lib/utils";
import { apiUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { DESTINATIONS, type Destination } from "@/lib/attachments/attachments";
import { checkAttachments } from "@/lib/attachments/check";
import { MAX_ATTACHMENTS, MAX_ATTACHMENTS_REQUEST, type PreparedAttachment } from "@/lib/attachments/prepare";

// Out of the proxy (src/proxy.ts), which would cut a body over 10 MB: the session is checked here.
export async function POST(req: Request) {
    const { user, error: authError } = await apiUser();
    if (authError) return authError;

    // With files: multipart (docs/chat-attachments.md); without, JSON as before.
    const multipart = req.headers.get("content-type")?.startsWith("multipart/form-data") ?? false;
    let conversationId: unknown, message: unknown, destination: unknown = "conversation";
    let uploads: File[] = [];

    if (multipart) {
        const length = req.headers.get("content-length");
        if (!length) return NextResponse.json({ error: "Longueur de la requête requise." }, { status: 411 });
        if (Number(length) > MAX_ATTACHMENTS_REQUEST) return NextResponse.json({ error: "Envoi trop volumineux." }, { status: 413 });

        const form = await req.formData().catch(() => null);
        if (!form) return NextResponse.json({ error: "Requête illisible." }, { status: 400 });
        conversationId = form.get("conversationId");
        message = form.get("message") ?? "";
        destination = form.get("destination") || "conversation";
        uploads = form.getAll("files").filter((entry): entry is File => entry instanceof File);
    } else {
        ({ conversationId, message } = await req.json().catch(() => ({})));
    }

    if (typeof conversationId !== "string" || typeof message !== "string" || (!message.trim() && uploads.length === 0)) {
        return NextResponse.json({ error: "Requête illisible : { conversationId, message }." }, { status: 400 });
    }
    if (!DESTINATIONS.includes(destination as Destination)) {
        return NextResponse.json({ error: "Destination inconnue." }, { status: 400 });
    }
    if (uploads.length > MAX_ATTACHMENTS) {
        return NextResponse.json({ error: `${MAX_ATTACHMENTS} fichiers au plus par message.` }, { status: 400 });
    }

    // The engine then works on this conversation: its history, and its owner's documents only.
    const conversation = await prisma.conversation.findUnique({ where: { id: conversationId, userId: user.id }, select: { projectId: true } });
    if (!conversation) {
        return NextResponse.json({ error: "Conversation introuvable." }, { status: 404 });
    }
    if (destination === "project" && !conversation.projectId) {
        return NextResponse.json({ error: "Cette conversation n'appartient à aucun projet." }, { status: 400 });
    }

    let files: PreparedAttachment[] = [];
    if (uploads.length > 0) {
        const checked = await checkAttachments(conversationId, uploads);
        if ("errors" in checked) {
            return NextResponse.json({ error: checked.error ?? "Fichiers refusés.", fichiers: checked.errors }, { status: 422 });
        }
        files = checked.files;
    }

    const generator = streamConversation({
        conversationId, userId: user.id, message, admin: user.role === "admin",
        files, destination: destination as Destination, projectId: conversation.projectId,
    });
    const stream = generatorToHttpStream(generator);

    return new Response(
        stream,
        {
            headers: {
                "Content-Type": "application/x-ndjson",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
            },
        }
    );
}
