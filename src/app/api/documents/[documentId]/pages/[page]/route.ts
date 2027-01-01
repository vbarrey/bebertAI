import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getDocumentFilePath } from "@/lib/documents/storage";
import { imageType, pageCacheKey, parsePageNumber, pdfPageInfo, renderPdfPage } from "@/lib/documents/pages";
import { apiUser } from "@/lib/session";

type RouteContext = {
    params: Promise<{
        documentId: string;
        page: string;
    }>;
};

const notFound = () => NextResponse.json({ error: "Page introuvable." }, { status: 404 });

/**
 * One page of a document as an image: a PDF page rendered by Poppler (cached), the image itself for page 1 of an
 * image document. A Drive document, opened in Drive's viewer, has no page here.
 */
export async function GET(
    _request: Request,
    { params }: RouteContext,
) {
    const { user, error: authError } = await apiUser();
    if (authError) return authError;

    const { documentId, page: rawPage } = await params;
    const page = parsePageNumber(rawPage);

    const document = page && await prisma.document.findUnique({
        where: {
            id: documentId,
            userId: user.id,
        },
        select: {
            storagePath: true,
            format: true,
            sourceType: true,
            checksum: true,
        },
    });

    if (!page || !document || document.sourceType !== "LOCAL" || !document.storagePath) return notFound();

    if (document.format === "PNG" || document.format === "JPEG") {
        return page === 1
            ? new Response(null, { status: 307, headers: { Location: `/api/documents/${encodeURIComponent(documentId)}` } })
            : notFound();
    }

    if (document.format !== "PDF") return notFound();

    const filePath = getDocumentFilePath(document.storagePath);
    const key = pageCacheKey(documentId, document.checksum);

    // A page after the last one, or a file pdfinfo cannot read.
    if (!await pdfPageInfo(filePath, page, key)) return notFound();

    try {
        const image = await renderPdfPage(filePath, page, key);

        return new NextResponse(new Uint8Array(image), {
            status: 200,
            headers: {
                "Content-Type": imageType(image),
                "Content-Length": image.byteLength.toString(),
                "Cache-Control": "private, max-age=86400",
            },
        });
    } catch (error) {
        console.error(`Failed to render page ${page} of document ${documentId}:`, error);

        return NextResponse.json({ error: "La page n'a pas pu être affichée." }, { status: 500 });
    }
}
