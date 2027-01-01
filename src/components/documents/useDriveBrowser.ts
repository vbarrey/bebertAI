"use client";

import { useEffect, useRef, useState } from "react";

import type { DriveFolderPage, DriveItem } from "@/lib/google-drive/client";

export type DriveConnection =
  | { connected: false }
  | { connected: true; email: string };

// A folder, or the results of a search when `search` is set (always the first step then).
export type FolderStep = {
  id: string;
  name: string;
  search?: string;
};

const ROOT: FolderStep = { id: "root", name: "Mon Drive" };
// The pseudo folders of the Drive client (SHARED_WITH_ME, SHARED_DRIVES).
export const DRIVE_VIEWS: FolderStep[] = [ROOT, { id: "sharedWithMe", name: "Partagés avec moi" }, { id: "sharedDrives", name: "Drives partagés" }];

// Delay after the last key before the search runs.
const SEARCH_DELAY_MS = 300;

export class NotConnectedError extends Error { }

async function fetchFolder(step: FolderStep, pageToken?: string): Promise<DriveFolderPage> {
  const params = new URLSearchParams(step.search ? { search: step.search } : { folderId: step.id });

  if (pageToken) {
    params.set("pageToken", pageToken);
  }

  const response = await fetch(`/api/google-drive/files?${params}`);
  const data = await response.json();

  if (response.status === 401) {
    throw new NotConnectedError();
  }

  if (!response.ok) {
    throw new Error(data.error ?? "Impossible de lister le dossier.");
  }

  return data;
}

/**
 * Browsing the user's Drive while `open`: the connection, the folder shown with its path, a search, the next page.
 * Everything is reset by `reset` (the dialog closed).
 */
export function useDriveBrowser(open: boolean) {
  // Undefined while the status loads.
  const [connection, setConnection] = useState<DriveConnection>();

  const [path, setPath] = useState<FolderStep[]>([ROOT]);
  const [items, setItems] = useState<DriveItem[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchText, setSearchText] = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Only the answer to the latest request is shown: an older search may answer last.
  const latestRequest = useRef(0);

  async function loadFolder(nextPath: FolderStep[], pageToken?: string) {
    const request = ++latestRequest.current;

    setLoading(true);
    setError(null);

    try {
      const page = await fetchFolder(nextPath[nextPath.length - 1], pageToken);

      if (request !== latestRequest.current) {
        return;
      }

      setPath(nextPath);
      setItems((current) => (pageToken ? [...current, ...page.items] : page.items));
      setNextPageToken(page.nextPageToken);
    } catch (error) {
      if (error instanceof NotConnectedError) {
        setConnection({ connected: false });
      } else {
        setError(error instanceof Error ? error.message : "Une erreur est survenue.");
      }
    } finally {
      if (request === latestRequest.current) {
        setLoading(false);
      }
    }
  }

  function handleSearchChange(value: string) {
    const text = value.trim();

    setSearchText(value);
    clearTimeout(searchTimer.current);

    searchTimer.current = setTimeout(
      () => loadFolder(text ? [{ id: "search", name: `Résultats pour « ${text} »`, search: text }] : [ROOT]),
      SEARCH_DELAY_MS,
    );
  }

  function openView(view: FolderStep) {
    clearTimeout(searchTimer.current);
    setSearchText("");
    loadFolder([view]);
  }

  useEffect(() => {
    if (!open) {
      return;
    }

    (async () => {
      try {
        const response = await fetch("/api/google-drive");
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error);
        }

        setConnection(data);

        if (data.connected) {
          await loadFolder([ROOT]);
        }
      } catch (error) {
        setConnection({ connected: false });
        setError(error instanceof Error ? error.message : "Une erreur est survenue.");
      }
    })();
  }, [open]);

  function reset() {
    setConnection(undefined);
    clearTimeout(searchTimer.current);
    setSearchText("");
    setPath([ROOT]);
    setItems([]);
    setNextPageToken(null);
    setError(null);
  }

  async function disconnect() {
    const response = await fetch("/api/google-drive", { method: "DELETE" });

    if (!response.ok) {
      setError("Impossible de déconnecter Google Drive.");
      return false;
    }

    setConnection({ connected: false });
    setSearchText("");
    setPath([ROOT]);
    setItems([]);
    return true;
  }

  return {
    connection,
    setConnection,
    path,
    items,
    nextPageToken,
    loading,
    error,
    setError,
    searchText,
    loadFolder,
    handleSearchChange,
    openView,
    reset,
    disconnect,
  };
}

export type DriveBrowser = ReturnType<typeof useDriveBrowser>;
