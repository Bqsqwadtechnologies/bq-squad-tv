import type { Firestore, QueryFilter } from "./firebase-admin";

/**
 * Short-lived in-memory cache for public catalog reads (home, search, channel lists).
 *
 * Every open tab or visitor used to re-read hundreds of Firestore documents per request.
 * Public catalog data is the same for everyone, so it is read once per 5 minutes per server
 * instance and shared; per-viewer filtering (age, country) still runs on every request.
 * Concurrent requests for the same key share one in-flight read.
 */

// Five minutes: the home page and search share one set of reads for every visitor.
export const CATALOG_CACHE_TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 300;

type Entry = { expiresAt: number; value?: unknown; pending?: Promise<unknown> };
const entries = new Map<string, Entry>();

function evictIfFull(now: number): void {
  if (entries.size < MAX_ENTRIES) return;
  for (const [key, entry] of entries) {
    if (!entry.pending && entry.expiresAt <= now) entries.delete(key);
  }
  while (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/**
 * Second tier shared by every server in the same data centre (the hosting platform's cache),
 * so a fresh server does not re-read hundreds of Firestore documents. Entries are kept for a
 * day so the last good copy can still be served when the database is failing (for example
 * when its daily quota runs out); freshness is checked against `ttlMs` on every read.
 */
const SHARED_KEEP_SECONDS = 24 * 60 * 60;
const SHARED_ORIGIN = "https://catalog-cache.bqsqwad.internal/v1/";

type SharedEntry = { at: number; value: unknown };

function sharedCache(): Cache | null {
  if (disabledForTests) return null;
  const store = (globalThis as { caches?: { default?: Cache } }).caches;
  return store?.default ?? null;
}

async function sharedGet(key: string): Promise<SharedEntry | null> {
  const cache = sharedCache();
  if (!cache) return null;
  try {
    const hit = await cache.match(SHARED_ORIGIN + encodeURIComponent(key));
    if (!hit) return null;
    const entry = (await hit.json()) as SharedEntry;
    return typeof entry?.at === "number" ? entry : null;
  } catch {
    return null;
  }
}

function sharedPut(key: string, value: unknown, at: number): void {
  const cache = sharedCache();
  if (!cache) return;
  let body: string;
  try {
    body = JSON.stringify({ at, value });
  } catch {
    return;
  }
  if (body.length > 4_000_000) return;
  void cache
    .put(
      SHARED_ORIGIN + encodeURIComponent(key),
      new Response(body, {
        headers: {
          "content-type": "application/json",
          "cache-control": "public, max-age=" + SHARED_KEEP_SECONDS,
        },
      }),
    )
    .catch(() => undefined);
}

const disabledForTests =
  typeof process !== "undefined" &&
  (process.env?.["VITEST"] === "true" || process.env?.["NODE_ENV"] === "test");

/** Last good value per key, kept even after it expires, to serve while the database fails. */
const lastGood = new Map<string, unknown>();
/** After a failure, wait this long before asking the database again for the same key. */
const FAILURE_BACKOFF_MS = 30_000;

/**
 * Return the cached value for `key`, loading it at most once per `ttlMs`. When loading fails,
 * the last good copy (from this server or the shared cache) is served instead of an error.
 */
export async function cachedValue<T>(
  key: string,
  loader: () => Promise<T>,
  ttlMs: number = CATALOG_CACHE_TTL_MS,
  now: () => number = Date.now,
): Promise<T> {
  const current = entries.get(key);
  if (current?.pending) return current.pending as Promise<T>;
  if (current && current.expiresAt > now() && "value" in current) return current.value as T;
  evictIfFull(now());
  const pending = (async (): Promise<T> => {
    const shared = await sharedGet(key);
    if (shared && shared.at + ttlMs > now()) {
      entries.set(key, { expiresAt: shared.at + ttlMs, value: shared.value });
      lastGood.set(key, shared.value);
      return shared.value as T;
    }
    try {
      const value = await loader();
      const at = now();
      entries.set(key, { expiresAt: at + ttlMs, value });
      lastGood.set(key, value);
      if (lastGood.size > MAX_ENTRIES * 2) lastGood.delete(lastGood.keys().next().value as string);
      sharedPut(key, value, at);
      return value;
    } catch (error) {
      const stale = lastGood.has(key) ? lastGood.get(key) : shared ? shared.value : undefined;
      if (stale !== undefined) {
        entries.set(key, { expiresAt: now() + Math.min(ttlMs, FAILURE_BACKOFF_MS), value: stale });
        return stale as T;
      }
      entries.delete(key);
      throw error;
    }
  })();
  entries.set(key, { expiresAt: 0, pending });
  return pending;
}

/** Drop cached catalog data (e.g. right after a title is approved) so it shows immediately. */
export function invalidateCatalogCache(prefix = ""): void {
  for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key);
  // The shared copy for the main catalog lists is dropped too, so changes show at once.
  const cache = sharedCache();
  if (!cache) return;
  for (const key of [...lastGood.keys()]) {
    if (key.startsWith(prefix))
      void cache.delete(SHARED_ORIGIN + encodeURIComponent(key)).catch(() => undefined);
  }
}

type Row = Record<string, unknown> & { __id: string };

/** Cached Firestore query. Each caller gets its own shallow copies so it may annotate rows. */
export async function cachedQuery(
  fs: Firestore,
  collectionId: string,
  options: { filters?: QueryFilter[]; limit?: number },
  ttlMs: number = CATALOG_CACHE_TTL_MS,
): Promise<Row[]> {
  const key = "query:" + collectionId + ":" + JSON.stringify(options);
  const rows = await cachedValue(key, () => fs.query(collectionId, options), ttlMs);
  return rows.map((row) => ({ ...row }));
}

/** Cached single-document read (missing documents are cached as null). */
export async function cachedDoc(
  fs: Firestore,
  path: string,
  ttlMs: number = CATALOG_CACHE_TTL_MS,
): Promise<Record<string, unknown> | null> {
  const doc = await cachedValue("doc:" + path, () => fs.getDoc(path), ttlMs);
  return doc ? { ...doc } : null;
}

/**
 * A view of `fs` whose `getDoc` and `query` go through the catalog cache; writes pass
 * straight through. Use it only for public catalog reads, never for per-user records.
 */
export function cachingFirestore(fs: Firestore, ttlMs: number = CATALOG_CACHE_TTL_MS): Firestore {
  const view = Object.create(fs) as Firestore;
  view.getDoc = (path: string) => cachedDoc(fs, path, ttlMs);
  view.query = ((collectionId: string, options?: { filters?: QueryFilter[]; limit?: number }) =>
    cachedQuery(fs, collectionId, options ?? {}, ttlMs)) as Firestore["query"];
  return view;
}

/**
 * Viewer for a public catalog request: the signed-in account when a valid bearer token is
 * sent, otherwise null (signed-out visitors browse with safe defaults).
 */
export async function optionalViewer<T>(
  request: Request,
  verify: (request: Request) => Promise<T>,
): Promise<T | null> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  try {
    return await verify(request);
  } catch {
    return null;
  }
}
