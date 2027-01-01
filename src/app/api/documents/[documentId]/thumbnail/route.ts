import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { DocumentFileError, documentThumbnail, thumbnailSize } from "@/lib/documents/file";
import { apiUser } from "@/lib/session";

type RouteContext = {
    params: Promise<{
        documentId: string;
    }>;
};

/** A JPEG thumbnail (?size=256, 512 or 768) of an image document or of page 1 of a PDF, local or in Drive. */
export async function GET(
    request: Request,
    { params }: RouteContext,
) {
    const { user, error: authError } = await apiUser();
    if (authError) return authError;

    const { documentId } = await params;
    const size = thumbnailSize(new URL(request.url).searchParams.get("size"));

    const document = await prisma.document.findUnique({
        where: {
            id: documentId,
            userId: user.id,
        },
        select: { id: true, userId: true, sourceType: true, storagePath: true, sourceRef: true, checksum: true, format: true },
    });

    if (!document) return NextResponse.json({ error: "Document introuvable." }, { status: 404 });

    try {
        const thumbnail = await documentThumbnail(document, size);
        if (!thumbnail) return NextResponse.json({ error: "Pas d'aperçu pour ce document." }, { status: 404 });

        return new NextResponse(new Uint8Array(thumbnail), {
            status: 200,
            headers: {
                "Content-Type": "image/jpeg",
                "Content-Length": thumbnail.byteLength.toString(),
                "Cache-Control": "private, max-age=86400",
            },
        });
    } catch (error) {
        if (error instanceof DocumentFileError) return NextResponse.json({ error: error.message }, { status: error.status });
        console.error(`Failed to make the thumbnail of document ${documentId}:`, error);

        return NextResponse.json({ error: "L'aperçu n'a pas pu être affiché." }, { status: 500 });
    }
}
