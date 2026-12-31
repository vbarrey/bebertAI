import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";

import { getDocumentFilePath } from "@/lib/documents/storage";
import { prisma } from "@/lib/prisma";
import { apiUser } from "@/lib/session";

/** The file of a chat attachment, to its owner only (docs/chat-attachments.md). */
export async function GET(_request: Request, { params }: { params: Promise<{ attachmentId: string }> }) {
    const { user, error: authError } = await apiUser();
    if (authError) return authError;

    const { attachmentId } = await params;
    const attachment = await prisma.messageAttachment.findFirst({
        where: { id: attachmentId, userId: user.id },
        select: { kind: true, mime: true, name: true, storagePath: true },
    });
    if (!attachment) return NextResponse.json({ error: "Pièce jointe introuvable." }, { status: 404 });

    let file: Buffer;
    try {
        file = await readFile(getDocumentFilePath(attachment.storagePath));
    } catch {
        return NextResponse.json({ error: "Le fichier de la pièce jointe est introuvable." }, { status: 404 });
    }

    return new NextResponse(new Uint8Array(file), {
        headers: {
            "Content-Type": attachment.mime === "text/plain" ? "text/plain; charset=utf-8" : attachment.mime,
            "Content-Length": file.byteLength.toString(),
            // Only an image is shown by the browser; a document is downloaded.
            "Content-Disposition": `${attachment.kind === "IMAGE" ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=3600",
        },
    });
}
