import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { documentFile } from "@/lib/documents/file";
import { boxToFractions, locateOnImage, pageCacheKey, pdfPageInfo } from "@/lib/documents/pages";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { apiUser } from "@/lib/session";

type RouteContext = {
    params: Promise<{
        chunkId: string;
    }>;
};

/**
 * Where a chunk sits: its document, its page and its box in fractions of the page from the top left corner, padded.
 * A PDF chunk has its box; an image chunk (read by the vision model, text only) is found by Tesseract on the image, the
 * first time only. On an image, `?text=` (a passage quoted by the answer, 300 characters at most) is outlined instead
 * of the whole chunk. No box when the page cannot be measured nor the text found.
 */
export async function GET(
    request: Request,
    { params }: RouteContext,
) {
    const { user, error: authError } = await apiUser();
    if (authError) return authError;

    const { chunkId } = await params;

    const chunk = await prisma.chunk.findFirst({
        where: {
            id: chunkId,
            document: { userId: user.id },
        },
        select: {
            documentId: true,
            pageNumber: true,
            text: true,
            x: true,
            y: true,
            width: true,
            height: true,
            document: {
                select: { id: true, userId: true, format: true, sourceType: true, storagePath: true, sourceRef: true, checksum: true },
            },
        },
    });

    if (!chunk) {
        return NextResponse.json({ error: "Extrait introuvable." }, { status: 404 });
    }

    const page = chunk.pageNumber ?? 1;
    const { document, x, y, width, height } = chunk;
    const key = pageCacheKey(chunk.documentId, document.checksum);
    let box = null;

    // The file of a Drive document is downloaded once (page cache); none when Drive refuses it.
    const filePath = () => documentFile(document).catch((error) => {
        console.warn(`No file for chunk ${chunkId}: ${(error as Error).message}`);
        return null;
    });

    if (document.format === "PNG" || document.format === "JPEG") {
        const imagePath = await filePath();
        const quoted = new URL(request.url).searchParams.get("text")?.trim().slice(0, 300);
        box = imagePath && await locateOnImage(
            imagePath,
            quoted || chunk.text,
            key,
            async () => (await getPipelineConfig()).parameters.extraction.ocrLanguages,
        ).catch((error) => {
            console.error(`Failed to locate chunk ${chunkId} on its image:`, error);
            return null;
        });
    } else if (
        document.format === "PDF" &&
        x !== null && y !== null && width !== null && height !== null
    ) {
        const pdfPath = await filePath();
        const info = pdfPath && await pdfPageInfo(pdfPath, page, key);
        box = info && boxToFractions({ x, y, width, height }, info);
    }

    return NextResponse.json(
        { documentId: chunk.documentId, page, box },
        { headers: { "Cache-Control": "private, max-age=3600" } },
    );
}
