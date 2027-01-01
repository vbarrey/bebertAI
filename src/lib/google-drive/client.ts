import { pipelineCapabilities } from "@/lib/pipeline/capabilities";
import { DocumentFormat, getDocumentFormat } from "@/lib/documents/format";

import { prisma } from "@/lib/prisma";

import { getGoogleDriveAccessToken, GoogleDriveAuthError, NO_DRIVE_ACCESS } from "./auth";

const DRIVE_API_URL = "https://www.googleapis.com/drive/v3";

export const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";

// Drive ids are letters, digits, - and _: checked before they go into a query.
const DRIVE_ID = /^[A-Za-z0-9_-]+$/;

export class GoogleDriveApiError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
        this.name = "GoogleDriveApiError";
    }
}

export type DriveItem = {
    id: string;
    name: string;
    mimeType: string;
    isFolder: boolean;
    // Import format of a file, null for a folder or a file the pipeline does not support.
    format: DocumentFormat | null;
    size: number | null;
    // SHA-256 of the content, given by Drive for the files it stores (not the Google Docs).
    checksum: string | null;
    modifiedTime: string;
    // First parent folder, null when out of reach (shared file, My Drive's root of another account).
    parentId: string | null;
    trashed: boolean;
    // Shared drive of the item, null in My Drive.
    driveId: string | null;
};

export type DriveFolderPage = {
    items: DriveItem[];
    nextPageToken: string | null;
};

type DriveFile = {
    id: string;
    name: string;
    mimeType: string;
    size?: string;
    sha256Checksum?: string;
    modifiedTime: string;
    parents?: string[];
    trashed?: boolean;
    driveId?: string;
};

export function isDriveId(value: string) {
    return DRIVE_ID.test(value);
}

// On the Drive connection of the user: their own files only.
async function driveRequest(userId: string, path: string, parameters: Record<string, string>): Promise<Response> {
    const response = await fetch(`${DRIVE_API_URL}${path}?${new URLSearchParams(parameters)}`, {
        headers: { Authorization: `Bearer ${await getGoogleDriveAccessToken(userId)}` },
    });

    if (!response.ok) {
        const body = await response.json().catch(() => undefined);

        // A connection made with the access to the files unticked: to connect again, the error saying how.
        if (response.status === 403 && /insufficient authentication scopes/i.test(body?.error?.message ?? "")) {
            await prisma.googleDriveConnection.deleteMany({ where: { userId } });
            throw new GoogleDriveAuthError(NO_DRIVE_ACCESS);
        }

        throw new GoogleDriveApiError(
            response.status,
            // The parameter at fault, when Drive names it: "Invalid Value (pageToken)".
            `Google Drive : ${response.status} ${body?.error?.message ?? response.statusText}${body?.error?.errors?.[0]?.location ? ` (${body.error.errors[0].location})` : ""}`,
        );
    }

    return response;
}

async function driveFetch<T>(userId: string, path: string, parameters: Record<string, string>): Promise<T> {
    return (await driveRequest(userId, path, parameters)).json();
}

const FILE_FIELDS = "id, name, mimeType, size, sha256Checksum, modifiedTime, parents, trashed, driveId";

function checkDriveId(id: string) {
    if (!isDriveId(id)) {
        throw new GoogleDriveApiError(400, `Identifiant Google Drive invalide : ${id}`);
    }
}

function toDriveItem(file: DriveFile): DriveItem {
    const isFolder = file.mimeType === FOLDER_MIME_TYPE;
    const format = isFolder ? null : getDocumentFormat(file.name, file.mimeType);

    return {
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        isFolder,
        format: format && pipelineCapabilities.import.supportedFormat.includes(format) ? format : null,
        size: file.size ? Number(file.size) : null,
        checksum: file.sha256Checksum?.toLowerCase() ?? null,
        modifiedTime: file.modifiedTime,
        parentId: file.parents?.[0] ?? null,
        trashed: file.trashed ?? false,
        driveId: file.driveId ?? null,
    };
}

// Pseudo folder id of the items shared with the user: they are not in My Drive ("root").
export const SHARED_WITH_ME = "sharedWithMe";
// Pseudo folder id of the shared drives the user is a member of.
export const SHARED_DRIVES = "sharedDrives";

/**
 * One page of the content of a folder ("root" for My Drive, SHARED_WITH_ME, SHARED_DRIVES), folders first, then by
 * name.
 */
export async function listDriveFolder(userId: string, folderId: string, pageToken?: string): Promise<DriveFolderPage> {
    checkDriveId(folderId);

    if (folderId === SHARED_DRIVES) {
        // Each shared drive as a folder: its id is the id of its root folder.
        const page = await driveFetch<{ drives: { id: string; name: string }[]; nextPageToken?: string }>(userId, "/drives", {
            pageSize: "100",
            ...(pageToken ? { pageToken } : {}),
        });

        return {
            items: page.drives.map((drive) => ({
                id: drive.id,
                name: drive.name,
                mimeType: FOLDER_MIME_TYPE,
                isFolder: true,
                format: null,
                size: null,
                checksum: null,
                modifiedTime: "",
                parentId: null,
                trashed: false,
                driveId: drive.id,
            })),
            nextPageToken: page.nextPageToken ?? null,
        };
    }

    return listDriveFiles(
        userId,
        folderId === SHARED_WITH_ME
            ? "sharedWithMe = true and trashed = false"
            : `'${folderId}' in parents and trashed = false`,
        pageToken,
    );
}

/**
 * Files and folders whose name contains `text`, in every folder of My Drive and of the shared items.
 */
export async function searchDrive(userId: string, text: string, pageToken?: string): Promise<DriveFolderPage> {
    // Drive query strings escape \ and ' with a backslash.
    const escaped = text.replace(/[\\']/g, "\\$&");

    return listDriveFiles(userId, `name contains '${escaped}' and trashed = false`, pageToken);
}

async function listDriveFiles(userId: string, q: string, pageToken?: string): Promise<DriveFolderPage> {
    const page = await driveFetch<{ files: DriveFile[]; nextPageToken?: string }>(userId, "/files", {
        q,
        fields: `nextPageToken, files(${FILE_FIELDS})`,
        orderBy: "folder, name",
        pageSize: "100",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        ...(pageToken ? { pageToken } : {}),
    });

    return {
        items: page.files.map(toDriveItem),
        nextPageToken: page.nextPageToken ?? null,
    };
}

export async function getDriveItem(userId: string, id: string): Promise<DriveItem> {
    checkDriveId(id);

    return toDriveItem(await driveFetch<DriveFile>(userId, `/files/${id}`, {
        fields: FILE_FIELDS,
        supportsAllDrives: "true",
    }));
}

/**
 * Every file under a folder, its subfolders included, with its path from that folder ("Folder/Sub/name.pdf").
 */
export async function listDriveFilesRecursive(
    userId: string,
    folder: Pick<DriveItem, "id" | "name">,
): Promise<(DriveItem & { relativePath: string })[]> {
    const files: (DriveItem & { relativePath: string })[] = [];
    let pageToken: string | undefined;

    do {
        const page = await listDriveFolder(userId, folder.id, pageToken);

        for (const item of page.items) {
            if (item.isFolder) {
                const children = await listDriveFilesRecursive(userId, item);

                files.push(...children.map((child) => ({ ...child, relativePath: `${folder.name}/${child.relativePath}` })));
            } else {
                files.push({ ...item, relativePath: `${folder.name}/${item.name}` });
            }
        }

        pageToken = page.nextPageToken ?? undefined;
    } while (pageToken);

    return files;
}

export type DriveTree = {
    // The root first (path ""), then each folder with its path from the root, without the root's name.
    folders: { id: string; parentId: string | null; path: string }[];
    files: DriveItem[];
};

/**
 * Every folder and file under a folder, its subfolders included: the tree of a synced source. Metadata only.
 */
export async function listDriveTree(userId: string, rootId: string): Promise<DriveTree> {
    const tree: DriveTree = { folders: [{ id: rootId, parentId: null, path: "" }], files: [] };
    // An item with several parents in the tree is listed once: its first parent walked wins.
    const seen = new Set([rootId]);

    // Breadth first: the folders array grows while it is walked.
    for (let index = 0; index < tree.folders.length; index++) {
        const folder = tree.folders[index]!;
        let pageToken: string | undefined;

        do {
            const page = await listDriveFolder(userId, folder.id, pageToken);

            for (const item of page.items) {
                if (seen.has(item.id)) continue;
                seen.add(item.id);

                if (item.isFolder) {
                    tree.folders.push({ id: item.id, parentId: folder.id, path: folder.path ? `${folder.path}/${item.name}` : item.name });
                } else {
                    tree.files.push({ ...item, parentId: folder.id });
                }
            }

            pageToken = page.nextPageToken ?? undefined;
        } while (pageToken);
    }

    return tree;
}

/** The cursor of the account's changes from now on (Changes API). */
export async function getStartPageToken(userId: string): Promise<string> {
    const { startPageToken } = await driveFetch<{ startPageToken: string }>(userId, "/changes/startPageToken", {
        supportsAllDrives: "true",
    });

    return startPageToken;
}

export type DriveChange = {
    fileId: string;
    // The file was deleted, or the account lost its access: no `item`.
    removed: boolean;
    item: DriveItem | null;
};

export type DriveChangesPage = {
    changes: DriveChange[];
    // One of the two: the next page, or the cursor to keep once the last page is read.
    nextPageToken: string | null;
    newStartPageToken: string | null;
};

/**
 * One page of the account's changes since `pageToken`, My Drive and shared drives. An expired or invalid token
 * answers a GoogleDriveApiError 410, or 400 naming the page token (isExpiredPageToken).
 */
export async function listChanges(userId: string, pageToken: string): Promise<DriveChangesPage> {
    const page = await driveFetch<{
        changes: { fileId: string; removed?: boolean; file?: DriveFile }[];
        nextPageToken?: string;
        newStartPageToken?: string;
    }>(userId, "/changes", {
        pageToken,
        fields: `nextPageToken, newStartPageToken, changes(fileId, removed, file(${FILE_FIELDS}))`,
        pageSize: "1000",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
    });

    return {
        changes: page.changes.map((change) => ({
            fileId: change.fileId,
            removed: change.removed ?? false,
            item: change.file ? toDriveItem(change.file) : null,
        })),
        nextPageToken: page.nextPageToken ?? null,
        newStartPageToken: page.newStartPageToken ?? null,
    };
}

export function isExpiredPageToken(error: unknown) {
    return error instanceof GoogleDriveApiError && (error.status === 410 || (error.status === 400 && /page ?token/i.test(error.message)));
}

// Content of a file, streamed from Drive.
export async function downloadDriveFile(userId: string, id: string): Promise<ReadableStream<Uint8Array>> {
    checkDriveId(id);

    const response = await driveRequest(userId, `/files/${id}`, { alt: "media", supportsAllDrives: "true" }).catch((error) => {
        throw error instanceof GoogleDriveApiError && error.status === 404
            ? new GoogleDriveApiError(404, "Fichier supprimé ou inaccessible dans Google Drive.")
            : error;
    });

    if (!response.body) {
        throw new GoogleDriveApiError(502, `Google Drive : contenu vide pour ${id}`);
    }

    return response.body;
}

// Retrying cannot help: the account has to be connected again, or the file is gone from Drive.
export function isPermanentDriveError(error: unknown) {
    return error instanceof GoogleDriveAuthError || (error instanceof GoogleDriveApiError && error.status === 404);
}
