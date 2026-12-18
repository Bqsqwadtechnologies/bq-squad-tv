import { useSyncExternalStore } from "react";

/**
 * Uploads that keep running while the producer moves around the site.
 *
 * The page that starts an upload registers it here; the transfer itself is not tied to the
 * page, so leaving it does not stop the upload. Any page can show the real percentage, and
 * the upload page picks the finished file up when the producer comes back.
 * Closing the tab or browser does stop it, so the browser asks before closing.
 */
export type BackgroundUpload = {
  id: string;
  fileName: string;
  /** Where the producer goes to see the upload. */
  href: string;
  percent: number;
  state: "running" | "done" | "failed";
  error?: string;
  /** What the finished upload produced, for the page to pick up. */
  result?: Record<string, string>;
  /** The page has already used the result. */
  consumed?: boolean;
};

const jobs = new Map<string, BackgroundUpload>();
const listeners = new Set<() => void>();
let snapshot: BackgroundUpload[] = [];

function emit() {
  snapshot = Array.from(jobs.values());
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let unloadGuard = false;
function guardUnload() {
  if (unloadGuard || typeof window === "undefined") return;
  unloadGuard = true;
  window.addEventListener("beforeunload", (event) => {
    if (Array.from(jobs.values()).some((job) => job.state === "running")) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
}

export function beginBackgroundUpload(job: { id: string; fileName: string; href: string }) {
  guardUnload();
  jobs.set(job.id, { ...job, percent: 0, state: "running" });
  emit();
}

export function updateBackgroundUpload(id: string, patch: Partial<BackgroundUpload>) {
  const current = jobs.get(id);
  if (!current) return;
  // The percentage only ever moves forward while running.
  const percent =
    patch.percent === undefined
      ? current.percent
      : current.state === "running" && patch.state === undefined
        ? Math.max(current.percent, Math.min(100, Math.round(patch.percent)))
        : Math.round(patch.percent);
  jobs.set(id, { ...current, ...patch, percent });
  emit();
}

export function finishBackgroundUpload(id: string, result: Record<string, string>) {
  updateBackgroundUpload(id, { state: "done", percent: 100, result });
}

export function failBackgroundUpload(id: string, error: string) {
  updateBackgroundUpload(id, { state: "failed", error });
}

export function getBackgroundUpload(id: string): BackgroundUpload | undefined {
  return jobs.get(id);
}

/** Marks a finished upload as picked up so it isn't applied twice. */
export function consumeBackgroundUpload(id: string) {
  const current = jobs.get(id);
  if (current) {
    jobs.set(id, { ...current, consumed: true });
    emit();
  }
}

export function dismissBackgroundUpload(id: string) {
  if (jobs.delete(id)) emit();
}

export function useBackgroundUploads(): BackgroundUpload[] {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => [],
  );
}

export function useBackgroundUpload(id: string): BackgroundUpload | undefined {
  return useBackgroundUploads().find((job) => job.id === id);
}
