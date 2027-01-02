// Browser side of the account-synced subtitle and audio choices. The Android app reads and
// writes the same server record, so a change on one carries to the other.
import { getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";
import {
  DEFAULT_PLAYBACK_PREFERENCES,
  normalizePlaybackPreferences,
  type PlaybackPreferences,
} from "@/lib/playback-preferences";

const LOCAL_KEY = "bq_playback_prefs";
const ENDPOINT = "/api/public/v1/profile/playback-preferences";

function readLocal(): PlaybackPreferences {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    return raw ? normalizePlaybackPreferences(JSON.parse(raw)) : DEFAULT_PLAYBACK_PREFERENCES;
  } catch {
    return DEFAULT_PLAYBACK_PREFERENCES;
  }
}

function writeLocal(prefs: PlaybackPreferences) {
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify(prefs));
  } catch {
    // private mode or storage full: the account copy still applies
  }
}

async function authHeaders(): Promise<Record<string, string> | null> {
  const token = await restoreWebSession().catch(() => null);
  if (!token) return null;
  return getWebAuthHeaders(token);
}

/** This device's saved choices right away, then the account's copy when signed in. */
export function localPlaybackPreferences(): PlaybackPreferences {
  return typeof window === "undefined" ? DEFAULT_PLAYBACK_PREFERENCES : readLocal();
}

export async function fetchPlaybackPreferences(): Promise<PlaybackPreferences> {
  const local = localPlaybackPreferences();
  try {
    const headers = await authHeaders();
    if (!headers) return local;
    const res = await fetch(ENDPOINT, { headers, cache: "no-store" });
    if (!res.ok) return local;
    const prefs = normalizePlaybackPreferences(await res.json());
    writeLocal(prefs);
    return prefs;
  } catch {
    return local;
  }
}

export async function savePlaybackPreferences(prefs: PlaybackPreferences): Promise<void> {
  writeLocal(prefs);
  try {
    const headers = await authHeaders();
    if (!headers) return;
    await fetch(ENDPOINT, {
      method: "PUT",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(prefs),
      cache: "no-store",
    });
  } catch {
    // saved on this device; the account copy updates next time
  }
}

export type CaptionLoad = { url: string } | { error: string };

/** Captions for a title as a local URL for a <track>, as uploaded or translated. */
export async function loadCaptionTrack(assetId: string, language: string): Promise<CaptionLoad> {
  try {
    const headers = (await authHeaders()) ?? {};
    const res = await fetch(
      `/api/public/v1/content-assets/${encodeURIComponent(assetId)}/captions?lang=${encodeURIComponent(language)}`,
      { headers },
    );
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      return { error: body?.message ?? "Captions could not be loaded right now." };
    }
    const vtt = await res.text();
    return { url: URL.createObjectURL(new Blob([vtt], { type: "text/vtt" })) };
  } catch {
    return { error: "Captions could not be loaded right now." };
  }
}
