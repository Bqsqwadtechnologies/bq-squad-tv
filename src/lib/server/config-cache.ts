import type { Firestore } from "./firebase-admin";

/**
 * Settings documents under `config/` (feature flags, pricing, platform settings) are read by
 * almost every request but change only when the owner edits them. Each server keeps a copy for
 * one minute, so thousands of requests share one Firestore read. An owner change on the same
 * server shows at once; other servers pick it up within a minute.
 */
export const CONFIG_CACHE_TTL_MS = 60_000;

type Entry = {
  expiresAt: number;
  value?: Record<string, unknown> | null;
  pending?: Promise<Record<string, unknown> | null>;
};
const entries = new Map<string, Entry>();

// Unit tests swap Firestore mocks between cases; a shared cache would leak one test's data
// into the next, so tests always read through.
const disabled =
  typeof process !== "undefined" &&
  (process.env?.["VITEST"] === "true" || process.env?.["NODE_ENV"] === "test");

export async function cachedConfigDoc(
  fs: Firestore,
  path: string,
  ttlMs: number = CONFIG_CACHE_TTL_MS,
): Promise<Record<string, unknown> | null> {
  if (disabled) return fs.getDoc(path);
  const now = Date.now();
  const hit = entries.get(path);
  if (hit?.pending) return copy(await hit.pending);
  if (hit && hit.expiresAt > now && "value" in hit) return copy(hit.value ?? null);
  const pending = fs.getDoc(path).then(
    (value) => {
      entries.set(path, { expiresAt: Date.now() + ttlMs, value });
      return value;
    },
    (error: unknown) => {
      // Database failing (e.g. daily quota used up): keep serving the last good settings for
      // a while instead of failing every request, and retry after 30 seconds.
      if (hit && "value" in hit) {
        entries.set(path, { expiresAt: Date.now() + 30_000, value: hit.value ?? null });
        return hit.value ?? null;
      }
      entries.delete(path);
      throw error;
    },
  );
  entries.set(path, { expiresAt: 0, pending });
  return copy(await pending);
}

/** Forget a cached settings document right after this server saves a new version. */
export function invalidateConfigDoc(path?: string): void {
  if (path) entries.delete(path);
  else entries.clear();
}

function copy(value: Record<string, unknown> | null): Record<string, unknown> | null {
  return value ? structuredClone(value) : null;
}
