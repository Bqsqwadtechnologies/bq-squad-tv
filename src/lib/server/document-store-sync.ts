// One-click Firestore -> Postgres copy for the Zillionaire console.
// Copies every document (root collections and all nested sub-collections) in
// resumable pages. It only inserts documents Postgres does not have yet, so it
// never overwrites anything written after the switch, and it can be re-run
// safely. When Firestore runs out of daily quota the run pauses with progress
// saved; pressing the button again (for example the next day) continues.

import {
  ApiError,
  Firestore,
  MIGRATION_STATE_PATH,
  decodeFields,
  resolvePostgresStore,
  type FirestoreValue,
} from "./firebase-admin";
import { pathFromDocName, splitDocPath } from "./postgres-document-store";

export type DocumentSyncState = {
  status: "idle" | "running" | "paused" | "done";
  collectionIds: string[];
  index: number;
  cursor: string | null;
  copied: number;
  scanned: number;
  completed: boolean;
  lastError: string | null;
  startedAt: string | null;
  updatedAt: string | null;
};

// Sub-collection names used by the app; discovery below adds any others found.
export const KNOWN_SUBCOLLECTIONS = [
  "notifications",
  "liveChat",
  "liveChatMutes",
  "settings",
  "watch",
  "uploads",
  "resumePositions",
  "liked",
  "devices",
  "comments",
  "titleReminders",
  "schedule",
  "master",
  "ledger",
  "followers",
  "watchlist",
  "subscriptions",
  "sessions",
  "sessionRevocation",
  "replays",
  "reminders",
  "notes",
  "members",
  "liveNotifications",
  "releaseNotifications",
  "heartbeats",
  "messages",
  "signals",
  "participants",
];

const PAGE_SIZE = 300;

export function emptySyncState(): DocumentSyncState {
  return {
    status: "idle",
    collectionIds: [],
    index: 0,
    cursor: null,
    copied: 0,
    scanned: 0,
    completed: false,
    lastError: null,
    startedAt: null,
    updatedAt: null,
  };
}

function readState(data: Record<string, unknown> | undefined): DocumentSyncState {
  const base = emptySyncState();
  if (!data) return base;
  return {
    ...base,
    ...data,
    collectionIds: Array.isArray(data["collectionIds"])
      ? (data["collectionIds"] as unknown[]).filter((id): id is string => typeof id === "string")
      : [],
  } as DocumentSyncState;
}

async function requirePg() {
  const pg = await resolvePostgresStore();
  if (!pg) {
    throw new ApiError(
      503,
      "POSTGRES_NOT_READY",
      "The Cloud database tables are not set up yet. Apply docs/database/postgres-document-store.sql first.",
    );
  }
  return pg;
}

export async function getSyncStatus(): Promise<{
  backend: "postgres" | "firestore";
  state: DocumentSyncState;
}> {
  const pg = await resolvePostgresStore();
  if (!pg) return { backend: "firestore", state: emptySyncState() };
  const doc = await pg.get(MIGRATION_STATE_PATH);
  return { backend: "postgres", state: readState(doc?.data) };
}

async function saveState(state: DocumentSyncState): Promise<void> {
  const pg = await requirePg();
  await pg.commit([
    {
      op: "set",
      path: MIGRATION_STATE_PATH,
      ...splitDocPath(MIGRATION_STATE_PATH),
      data: { ...state, updatedAt: new Date().toISOString() } as Record<string, unknown>,
      mask: null,
      exists: null,
    },
  ]);
}

async function firestoreJson(url: string, legacy: Firestore, body: unknown): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: legacy.legacyHeaders(),
    body: JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => ({}))) as unknown;
  if (!response.ok) {
    const message =
      (parsed as { error?: { message?: string } } | Array<{ error?: { message?: string } }>) &&
      (Array.isArray(parsed)
        ? parsed[0]?.error?.message
        : parsed && (parsed as { error?: { message?: string } }).error?.message);
    throw new Error(message || `Firestore request failed (${response.status}).`);
  }
  return parsed;
}

async function listCollectionIds(legacy: Firestore, docPath: string | null): Promise<string[]> {
  const base = legacy.legacyDocumentsUrl();
  const url = docPath ? `${base}/${docPath}:listCollectionIds` : `${base}:listCollectionIds`;
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const body = (await firestoreJson(url, legacy, {
      pageSize: 300,
      ...(pageToken ? { pageToken } : {}),
    })) as { collectionIds?: string[]; nextPageToken?: string };
    ids.push(...(body.collectionIds ?? []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return ids;
}

async function discoverCollections(legacy: Firestore): Promise<string[]> {
  const roots = await listCollectionIds(legacy, null);
  const found = new Set<string>([...roots, ...KNOWN_SUBCOLLECTIONS]);
  // Sample a few documents per root collection to find unknown sub-collections.
  for (const root of roots) {
    const sample = (await firestoreJson(`${legacy.legacyDocumentsUrl()}:runQuery`, legacy, {
      structuredQuery: {
        from: [{ collectionId: root }],
        select: { fields: [{ fieldPath: "__name__" }] },
        limit: 3,
      },
    })) as Array<{ document?: { name: string } }>;
    for (const row of sample) {
      if (!row.document) continue;
      for (const id of await listCollectionIds(legacy, pathFromDocName(row.document.name))) {
        found.add(id);
      }
    }
  }
  found.delete("_system");
  return [...found].sort();
}

/** Runs the copy for up to `budgetMs`, saving progress after every page. */
export async function runSyncStep(options?: {
  budgetMs?: number;
  reset?: boolean;
}): Promise<DocumentSyncState> {
  const pg = await requirePg();
  const budgetMs = Math.max(2_000, Math.min(options?.budgetMs ?? 20_000, 50_000));
  const deadline = Date.now() + budgetMs;
  let state = options?.reset
    ? emptySyncState()
    : readState((await pg.get(MIGRATION_STATE_PATH))?.data);
  if (state.completed && !options?.reset) return state;

  let legacy: Firestore;
  try {
    legacy = await Firestore.createLegacy();
  } catch {
    state = {
      ...state,
      status: "paused",
      lastError: "Firebase service account is not configured.",
    };
    await saveState(state);
    return state;
  }

  state = {
    ...state,
    status: "running",
    lastError: null,
    startedAt: state.startedAt ?? new Date().toISOString(),
  };
  try {
    if (state.collectionIds.length === 0) {
      state.collectionIds = await discoverCollections(legacy);
      state.index = 0;
      state.cursor = null;
      await saveState(state);
    }
    while (state.index < state.collectionIds.length && Date.now() < deadline) {
      const collectionId = state.collectionIds[state.index] as string;
      const rows = (await firestoreJson(`${legacy.legacyDocumentsUrl()}:runQuery`, legacy, {
        structuredQuery: {
          from: [{ collectionId, allDescendants: true }],
          orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
          ...(state.cursor
            ? { startAt: { values: [{ referenceValue: state.cursor }], before: false } }
            : {}),
          limit: PAGE_SIZE,
        },
      })) as Array<{ document?: { name: string; fields?: Record<string, FirestoreValue> } }>;
      const docs = rows
        .filter(
          (row): row is { document: { name: string; fields?: Record<string, FirestoreValue> } } =>
            Boolean(row.document),
        )
        .map((row) => ({
          name: row.document.name,
          path: pathFromDocName(row.document.name),
          data: decodeFields(row.document.fields ?? {}),
        }));
      state.copied += await pg.importMany(docs.map(({ path, data }) => ({ path, data })));
      state.scanned += docs.length;
      if (docs.length < PAGE_SIZE) {
        state.index += 1;
        state.cursor = null;
      } else {
        state.cursor = (docs[docs.length - 1] as { name: string }).name;
      }
      await saveState(state);
    }
    if (state.index >= state.collectionIds.length) {
      state = { ...state, status: "done", completed: true, cursor: null };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    state = {
      ...state,
      status: "paused",
      lastError: /quota|exhausted|429/i.test(message)
        ? "Firestore's daily free limit was reached. Progress is saved — run again after the limit resets."
        : message.slice(0, 300),
    };
  }
  await saveState(state);
  return state;
}
