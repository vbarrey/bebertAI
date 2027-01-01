import { readFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { DocumentFileError, documentFile } from "@/lib/documents/file";
import { imageType, pageCacheKey, parsePageNumber, pdfPageInfo, renderPdfPage } from "@/lib/documents/pages";
import { apiUser } from "@/lib/session";

type RouteContext = {
    params: Promise<{
        documentId: string;
        page: string;
    }>;
};

const notFound = () => NextResponse.json({ error: "Page introuvable." }, { status: 404 });

const imageResponse = (image: Buffer, contentType: string) => new NextResponse(new Uint8Array(image), {
    status: 200,
    headers: {
        "Content-Type": contentType,
        "Content-Length": image.byteLength.toString(),
        "Cache-Control": "private, max-age=86400",
    },
});

/**
 * One page of a document as an image, local or in Drive: a PDF page rendered by Poppler (cached), the image itself for
 * page 1 of an image document.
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
        select: { id: true, userId: true, storagePath: true, sourceRef: true, format: true, sourceType: true, checksum: true },
    });

    if (!page || !document) return notFound();

    const isImage = document.format === "PNG" || document.format === "JPEG";
    if (isImage ? page !== 1 : document.format !== "PDF") return notFound();

    try {
        const filePath = await documentFile(document);
        if (isImage) return imageResponse(await readFile(filePath), document.format === "PNG" ? "image/png" : "image/jpeg");

        const key = pageCacheKey(documentId, document.checksum);
        // A page after the last one, or a file pdfinfo cannot read.
        if (!await pdfPageInfo(filePath, page, key)) return notFound();

        const image = await renderPdfPage(filePath, page, key);
        return imageResponse(image, imageType(image));
    } catch (error) {
        if (error instanceof DocumentFileError) return NextResponse.json({ error: error.message }, { status: error.status });
        // A local file missing from the disk.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return notFound();
        console.error(`Failed to render page ${page} of document ${documentId}:`, error);

        return NextResponse.json({ error: "La page n'a pas pu être affichée." }, { status: 500 });
    }
}
