// Browser side of the account-synced viewer lists: Continue Watching and My List.
// The Android app reads and writes the same server lists, so both stay in step.
import { getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";
import type { ContinueWatchingItem } from "@/lib/continue-watching";

export type { ContinueWatchingItem };

export type WatchlistItem = {
  titleId: string;
  titleName: string;
  posterUrl: string | null;
  addedAt: string;
};

async function authedFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
  const token = await restoreWebSession();
  if (!token) return null;
  const headers = {
    ...(init.body ? { "content-type": "application/json" } : {}),
    ...(await getWebAuthHeaders(token)),
    ...((init.headers as Record<string, string> | undefined) ?? {}),
  };
  return fetch(path, { ...init, headers, cache: "no-store" });
}

/** Signed-in viewer's Continue Watching list, newest first; empty when signed out or on error. */
export async function fetchContinueWatching(): Promise<ContinueWatchingItem[]> {
  try {
    const res = await authedFetch("/api/public/v1/continue-watching");
    if (!res || !res.ok) return [];
    const data = (await res.json()) as { items?: ContinueWatchingItem[] };
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    return [];
  }
}

/** Signed-in viewer's My List, newest first; empty when signed out or on error. */
export async function fetchWatchlist(): Promise<WatchlistItem[]> {
  try {
    const res = await authedFetch("/api/public/v1/watchlist");
    if (!res || !res.ok) return [];
    const data = (await res.json()) as { items?: Array<Record<string, unknown>> };
    if (!Array.isArray(data.items)) return [];
    return data.items
      .filter((row) => typeof row["titleId"] === "string")
      .map((row) => ({
        titleId: String(row["titleId"]),
        titleName: typeof row["titleName"] === "string" ? row["titleName"] : "Untitled",
        posterUrl: typeof row["posterUrl"] === "string" ? row["posterUrl"] : null,
        addedAt: typeof row["addedAt"] === "string" ? row["addedAt"] : "",
      }));
  } catch {
    return [];
  }
}

export async function removeFromWatchlist(titleId: string): Promise<boolean> {
  try {
    const res = await authedFetch("/api/public/v1/watchlist/" + encodeURIComponent(titleId), {
      method: "DELETE",
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export type ResumePosition = {
  titleId: string;
  title: string;
  positionSeconds: number;
  durationSeconds: number;
  posterUrl?: string;
};

/** Saves where the viewer stopped, so the app and other browsers can resume there. */
export async function saveResumePosition(position: ResumePosition): Promise<void> {
  const duration = Math.floor(position.durationSeconds);
  const at = Math.floor(position.positionSeconds);
  if (!position.titleId || !position.title || !Number.isFinite(duration) || duration < 1) return;
  if (!Number.isFinite(at) || at < 0) return;
  try {
    await authedFetch("/api/public/v1/continue-watching/position", {
      method: "POST",
      keepalive: true,
      body: JSON.stringify({
        titleId: position.titleId,
        title: position.title.slice(0, 200),
        positionSeconds: Math.min(at, duration),
        durationSeconds: duration,
        ...(position.posterUrl?.startsWith("http") ? { posterUrl: position.posterUrl } : {}),
      }),
    });
  } catch {
    // Progress still lives on this device; the next save will try again.
  }
}

/** Saved position for one title from the account, or 0. */
export async function fetchResumeSeconds(titleId: string): Promise<number> {
  const items = await fetchContinueWatching();
  return items.find((item) => item.titleId === titleId)?.positionSeconds ?? 0;
}
