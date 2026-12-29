// Server-side Firebase Admin access for the Lovable-hosted BQ SQWAD TV API.
// Uses the service-account JSON credential with the Firestore REST API and
// Web Crypto (no Node-only Firebase Admin SDK), so it runs on the hosting edge.
// All credential reads happen inside functions — never at module scope.
//
// DATA STORE: once the Postgres schema in docs/database/postgres-document-store.sql
// is applied to Lovable Cloud, every `Firestore` call below transparently reads
// and writes Postgres instead (same document paths, same results). Missing
// documents are copied over from Firestore on first read while Firestore still
// answers. Set DOCUMENT_STORE=firestore to force the old behaviour.

import {
  DocumentStoreError,
  PostgresDocumentStore,
  fieldKeys,
  pathFromDocName,
  readNested,
  splitDocPath,
  type PgCheck,
  type PgWrite,
} from "./postgres-document-store";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

type ServiceAccount = {
  client_email: string;
  private_key: string;
  project_id: string;
};

function getServiceAccount(): ServiceAccount {
  const raw = process.env["FIREBASE_SERVICE_ACCOUNT_JSON"];
  if (!raw) {
    throw new ApiError(
      503,
      "FIREBASE_NOT_CONFIGURED",
      "Firebase service account is not configured.",
    );
  }
  let parsed: Partial<ServiceAccount>;
  try {
    parsed = JSON.parse(raw) as Partial<ServiceAccount>;
  } catch {
    throw new ApiError(
      503,
      "FIREBASE_NOT_CONFIGURED",
      "Firebase service account configuration is invalid.",
    );
  }
  if (!parsed.client_email || !parsed.private_key || !parsed.project_id) {
    throw new ApiError(
      503,
      "FIREBASE_NOT_CONFIGURED",
      "Firebase service account configuration is incomplete.",
    );
  }
  return parsed as ServiceAccount;
}

export function getFirebaseProjectId(): string {
  return getServiceAccount().project_id;
}

// ---- base64url / PEM helpers ----

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

export function base64UrlEncodeBytes(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlEncode(value: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(value));
}

export function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function pemToBytes(pem: string): Uint8Array {
  const base64 = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export { toArrayBuffer };

// ---- service-account OAuth access token ----

const cachedAccessTokens = new Map<string, { token: string; expiresAt: number }>();

export async function getAdminAccessToken(
  scope = "https://www.googleapis.com/auth/datastore",
): Promise<string> {
  const cachedAccessToken = cachedAccessTokens.get(scope);
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.token;
  }
  const serviceAccount = getServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    `${base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.` +
    base64UrlEncode(
      JSON.stringify({
        iss: serviceAccount.client_email,
        scope,
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600,
      }),
    );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(pemToBytes(serviceAccount.private_key)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    toArrayBuffer(new TextEncoder().encode(unsigned)),
  );
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${base64UrlEncodeBytes(new Uint8Array(signature))}`,
    }),
  });
  const payload = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!response.ok || !payload.access_token) {
    throw new ApiError(
      502,
      "GOOGLE_AUTH_FAILED",
      `Could not obtain a Google access token (${payload.error ?? response.status}).`,
    );
  }
  cachedAccessTokens.set(scope, {
    token: payload.access_token,
    expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
  });
  return payload.access_token;
}

/**
 * Mints a Firebase custom sign-in token for an existing account. The website exchanges it
 * with Firebase for a normal session, so a person already signed in to the app can open a
 * website console without signing in again. Valid for at most one hour (Firebase's limit).
 */
export async function createFirebaseCustomToken(uid: string): Promise<string> {
  const serviceAccount = getServiceAccount();
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    `${base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.` +
    base64UrlEncode(
      JSON.stringify({
        iss: serviceAccount.client_email,
        sub: serviceAccount.client_email,
        aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
        iat: now,
        exp: now + 300,
        uid,
      }),
    );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(pemToBytes(serviceAccount.private_key)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    toArrayBuffer(new TextEncoder().encode(unsigned)),
  );
  return `${unsigned}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;
}

// ---- Firestore value codecs ----

export type FirestoreValue = Record<string, unknown>;

export function encodeValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  if (typeof value === "object") {
    return { mapValue: { fields: encodeFields(value as Record<string, unknown>) } };
  }
  throw new Error(`Unsupported Firestore value type: ${typeof value}`);
}

export function encodeFields(fields: Record<string, unknown>): Record<string, FirestoreValue> {
  const encoded: Record<string, FirestoreValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) encoded[key] = encodeValue(value);
  }
  return encoded;
}

export function decodeValue(value: FirestoreValue): unknown {
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return value["booleanValue"];
  if ("integerValue" in value) return Number(value["integerValue"]);
  if ("doubleValue" in value) return value["doubleValue"];
  if ("stringValue" in value) return value["stringValue"];
  if ("timestampValue" in value) return value["timestampValue"];
  if ("arrayValue" in value) {
    const values = (value["arrayValue"] as { values?: FirestoreValue[] } | undefined)?.values ?? [];
    return values.map(decodeValue);
  }
  if ("mapValue" in value) {
    const fields =
      (value["mapValue"] as { fields?: Record<string, FirestoreValue> } | undefined)?.fields ?? {};
    return decodeFields(fields);
  }
  return null;
}

export function decodeFields(fields: Record<string, FirestoreValue>): Record<string, unknown> {
  const decoded: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) decoded[key] = decodeValue(value);
  return decoded;
}

// ---- Firestore REST client ----

export type FirestoreWrite =
  | {
      update: { name: string; fields: Record<string, FirestoreValue> };
      updateMask?: { fieldPaths: string[] };
      currentDocument?: { exists: boolean };
    }
  | { delete: string }
  | {
      transform: {
        document: string;
        fieldTransforms: Array<{
          fieldPath: string;
          increment?: FirestoreValue;
          setToServerValue?: string;
        }>;
      };
    };

export type QueryFilter = {
  field: string;
  op: "EQUAL" | "LESS_THAN" | "GREATER_THAN" | "GREATER_THAN_OR_EQUAL" | "ARRAY_CONTAINS";
  value: unknown;
};

export type FirestoreQueryTarget = { parentPath: string | null; collectionId: string };

export type FirestoreBatchGetEntry = {
  found?: { name: string; fields?: Record<string, FirestoreValue> };
  missing?: string;
};

export function orderBatchGetDocuments(
  requestedNames: string[],
  responses: FirestoreBatchGetEntry[],
): Array<Record<string, unknown> | null> {
  const byName = new Map<string, FirestoreBatchGetEntry>();
  for (const response of responses) {
    const name = response.found?.name ?? response.missing;
    if (!name || byName.has(name)) {
      throw new ApiError(
        502,
        "FIRESTORE_ERROR",
        "Firestore returned an invalid transactional read response.",
      );
    }
    byName.set(name, response);
  }
  return requestedNames.map((name) => {
    const response = byName.get(name);
    if (!response) {
      throw new ApiError(
        502,
        "FIRESTORE_ERROR",
        "Firestore omitted a document from a transactional read.",
      );
    }
    return response.found ? decodeFields(response.found.fields ?? {}) : null;
  });
}

export function resolveFirestoreQueryTarget(collectionPath: string): FirestoreQueryTarget {
  const segments = collectionPath.split("/");
  if (
    segments.length === 0 ||
    segments.length % 2 !== 1 ||
    segments.some((segment) => !/^[A-Za-z0-9_-]{1,150}$/.test(segment))
  ) {
    throw new ApiError(
      400,
      "INVALID_QUERY_PATH",
      "Firestore queries require a valid collection path.",
    );
  }
  return {
    parentPath: segments.length > 1 ? segments.slice(0, -1).join("/") : null,
    collectionId: segments[segments.length - 1] as string,
  };
}

// ---- Postgres backend selection & Firestore read-through ----

type BackendCache = { store: PostgresDocumentStore | null; checkedAt: number };
let backendCache: BackendCache | null = null;
let backendProbe: Promise<PostgresDocumentStore | null> | null = null;
const BACKEND_RETRY_MS = 60_000;

/** Resolves the Postgres store when its schema exists; null keeps Firestore. */
export async function resolvePostgresStore(): Promise<PostgresDocumentStore | null> {
  const mode = (process.env["DOCUMENT_STORE"] ?? "auto").trim().toLowerCase();
  if (mode === "firestore") return null;
  if (!process.env["SUPABASE_URL"] || !process.env["SUPABASE_SERVICE_ROLE_KEY"]) return null;
  if (backendCache?.store) return backendCache.store;
  if (backendCache && Date.now() - backendCache.checkedAt < BACKEND_RETRY_MS) return null;
  if (!backendProbe) {
    backendProbe = (async () => {
      try {
        const store = await PostgresDocumentStore.create();
        if (mode !== "postgres") await store.probe();
        backendCache = { store, checkedAt: Date.now() };
        return store;
      } catch (error) {
        console.warn("[data-store] Postgres store unavailable; using Firestore.", String(error));
        backendCache = { store: null, checkedAt: Date.now() };
        return null;
      } finally {
        backendProbe = null;
      }
    })();
  }
  return backendProbe;
}

/** Test hook: forget the cached backend decision. */
export function resetDocumentBackendForTests(): void {
  backendCache = null;
  backendProbe = null;
  fallbackState.missing.clear();
  fallbackState.breakerUntil = 0;
  fallbackState.migrationCompleteCheckedAt = 0;
  fallbackState.migrationComplete = false;
}

export const MIGRATION_STATE_PATH = "_system/documentStoreMigration";

const fallbackState = {
  missing: new Map<string, number>(),
  breakerUntil: 0,
  migrationComplete: false,
  migrationCompleteCheckedAt: 0,
};
const MISSING_TTL_MS = 30 * 60_000;
const MISSING_MAX = 20_000;
const BREAKER_MS = 10 * 60_000;
const MIGRATION_CHECK_MS = 5 * 60_000;

function hasServiceAccount(): boolean {
  try {
    getServiceAccount();
    return true;
  } catch {
    return false;
  }
}

function legacyProjectId(): string {
  try {
    return getServiceAccount().project_id;
  } catch {
    return "bq-sqwad-tv";
  }
}

async function fallbackActive(pg: PostgresDocumentStore): Promise<boolean> {
  const flag = (process.env["DOCUMENT_STORE_FALLBACK"] ?? "on").trim().toLowerCase();
  if (flag === "off" || flag === "false" || flag === "0") return false;
  if (Date.now() < fallbackState.breakerUntil) return false;
  if (!hasServiceAccount()) return false;
  if (Date.now() - fallbackState.migrationCompleteCheckedAt > MIGRATION_CHECK_MS) {
    fallbackState.migrationCompleteCheckedAt = Date.now();
    try {
      const state = await pg.get(MIGRATION_STATE_PATH);
      fallbackState.migrationComplete = state?.data["completed"] === true;
    } catch {
      // keep previous value
    }
  }
  return !fallbackState.migrationComplete;
}

function rememberMissing(path: string): void {
  if (fallbackState.missing.size >= MISSING_MAX) {
    const oldest = fallbackState.missing.keys().next().value;
    if (oldest !== undefined) fallbackState.missing.delete(oldest);
  }
  fallbackState.missing.set(path, Date.now() + MISSING_TTL_MS);
}

function knownMissing(path: string): boolean {
  const until = fallbackState.missing.get(path);
  if (until === undefined) return false;
  if (until < Date.now()) {
    fallbackState.missing.delete(path);
    return false;
  }
  return true;
}

/**
 * Copies documents that exist in Firestore but not yet in Postgres. Firestore
 * errors (for example the daily quota) never fail the request: they pause the
 * read-through for a while and the app carries on with Postgres data only.
 */
async function hydrateFromFirestore(pg: PostgresDocumentStore, paths: string[]): Promise<number> {
  const candidates = [...new Set(paths)].filter((path) => !knownMissing(path));
  if (candidates.length === 0) return 0;
  if (!(await fallbackActive(pg))) return 0;
  let tombstoned: Set<string>;
  try {
    tombstoned = await pg.tombstoned(candidates);
  } catch {
    return 0;
  }
  const wanted = candidates.filter((path) => !tombstoned.has(path));
  for (const path of tombstoned) rememberMissing(path);
  if (wanted.length === 0) return 0;
  let legacy: Firestore;
  try {
    legacy = await Firestore.createLegacy();
  } catch {
    fallbackState.breakerUntil = Date.now() + BREAKER_MS;
    return 0;
  }
  const found: Array<{ path: string; data: Record<string, unknown> }> = [];
  for (const path of wanted.slice(0, 25)) {
    try {
      const data = await legacy.getDoc(path);
      if (data) found.push({ path, data });
      else rememberMissing(path);
    } catch (error) {
      console.warn("[data-store] Firestore read-through paused:", String(error));
      fallbackState.breakerUntil = Date.now() + BREAKER_MS;
      break;
    }
  }
  if (found.length === 0) return 0;
  try {
    return await pg.importMany(found);
  } catch {
    return 0;
  }
}

function toApiError(error: unknown): unknown {
  if (error instanceof DocumentStoreError) {
    if (error.kind === "conflict") {
      return new ApiError(409, "CONFLICT", "A concurrent update conflicted; retry the request.");
    }
    return new ApiError(502, "FIRESTORE_ERROR", "Database request failed.", {
      store: "postgres",
      ...(error.pgCode ? { pgCode: error.pgCode } : {}),
    });
  }
  return error;
}

function convertWrite(write: FirestoreWrite): { write: PgWrite; needsExisting: boolean } {
  if ("delete" in write) {
    return {
      write: { op: "delete", path: pathFromDocName(write.delete), exists: null },
      needsExisting: false,
    };
  }
  if ("transform" in write) {
    const path = pathFromDocName(write.transform.document);
    return {
      write: {
        op: "transform",
        path,
        ...splitDocPath(path),
        transforms: write.transform.fieldTransforms.map((transform) => {
          const keys = fieldKeys(transform.fieldPath);
          if (transform.increment) {
            const inc = transform.increment;
            const raw =
              "integerValue" in inc
                ? String(inc["integerValue"])
                : "doubleValue" in inc
                  ? String(inc["doubleValue"])
                  : "0";
            return { keys, increment: raw };
          }
          return { keys, serverTime: transform.setToServerValue === "REQUEST_TIME" };
        }),
      },
      needsExisting: true,
    };
  }
  const path = pathFromDocName(write.update.name);
  const data = decodeFields(write.update.fields ?? {});
  const mask = write.updateMask?.fieldPaths;
  const exists = write.currentDocument ? write.currentDocument.exists : null;
  return {
    write: {
      op: "set",
      path,
      ...splitDocPath(path),
      data,
      mask: mask
        ? mask.map((fieldPath) => {
            const value = readNested(data, fieldPath);
            return value === undefined
              ? { keys: fieldKeys(fieldPath), remove: true }
              : { keys: fieldKeys(fieldPath), value };
          })
        : null,
      exists,
    },
    needsExisting: Boolean(mask) || exists === true,
  };
}

export class Firestore {
  private constructor(
    private readonly projectId: string,
    private readonly token: string,
    private readonly pg: PostgresDocumentStore | null = null,
  ) {}

  static async create(): Promise<Firestore> {
    const pg = await resolvePostgresStore();
    if (pg) return new Firestore(legacyProjectId(), "", pg);
    return Firestore.createLegacy();
  }

  /** Always talks to Firestore itself (used for read-through and data sync). */
  static async createLegacy(): Promise<Firestore> {
    const serviceAccount = getServiceAccount();
    return new Firestore(serviceAccount.project_id, await getAdminAccessToken());
  }

  /** "postgres" once the Cloud database schema is live, otherwise "firestore". */
  get backend(): "postgres" | "firestore" {
    return this.pg ? "postgres" : "firestore";
  }

  /** Legacy Firestore REST base URL (data sync tooling only). */
  legacyDocumentsUrl(): string {
    return this.documentsUrl();
  }

  /** Legacy Firestore auth headers (data sync tooling only). */
  legacyHeaders(): Record<string, string> {
    return this.headers();
  }

  private documentsUrl(): string {
    return `https://firestore.googleapis.com/v1/projects/${this.projectId}/databases/(default)/documents`;
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, "content-type": "application/json" };
  }

  docName(path: string): string {
    return `projects/${this.projectId}/databases/(default)/documents/${path}`;
  }

  async get(path: string): Promise<Record<string, unknown> | null> {
    return this.getDoc(path);
  }

  async set(
    path: string,
    fields: Record<string, unknown>,
    options?: { merge?: boolean; mustNotExist?: boolean },
  ): Promise<void> {
    if (options?.merge) {
      const existing = await this.getDoc(path);
      if (existing) return this.patchDoc(path, fields);
      try {
        return await this.setDoc(path, fields, { mustNotExist: true });
      } catch (error) {
        if (error instanceof ApiError && error.code === "CONFLICT") {
          return this.patchDoc(path, fields);
        }
        throw error;
      }
    }
    return this.setDoc(path, fields, options);
  }

  async listDocs(
    collectionId: string,
    options?: number | { limit?: number },
  ): Promise<
    Array<Record<string, unknown> & { id: string; __id: string; data: Record<string, unknown> }>
  > {
    const limit = typeof options === "number" ? options : options?.limit;
    const rows = await this.query(collectionId, limit ? { limit } : undefined);
    return rows.map((r) => ({
      ...r,
      id: r.__id,
      data: r,
    }));
  }

  async getDoc(path: string): Promise<Record<string, unknown> | null> {
    if (this.pg) {
      const pg = this.pg;
      try {
        const doc = await pg.get(path);
        if (doc) return doc.data;
        if ((await hydrateFromFirestore(pg, [path])) > 0) {
          return (await pg.get(path))?.data ?? null;
        }
        return null;
      } catch (error) {
        throw toApiError(error);
      }
    }
    const response = await fetch(`${this.documentsUrl()}/${path}`, { headers: this.headers() });
    if (response.status === 404) return null;
    const body = (await response.json()) as {
      fields?: Record<string, FirestoreValue>;
      error?: { message?: string };
    };
    if (!response.ok)
      throw new ApiError(502, "FIRESTORE_ERROR", body.error?.message ?? "Firestore read failed.");
    return decodeFields(body.fields ?? {});
  }

  async setDoc(
    path: string,
    fields: Record<string, unknown>,
    options?: { merge?: boolean; mustNotExist?: boolean },
  ): Promise<void> {
    if (options?.merge) {
      const existing = await this.getDoc(path);
      if (existing) return this.patchDoc(path, fields);
      try {
        return await this.setDoc(path, fields, { mustNotExist: true });
      } catch (error) {
        if (error instanceof ApiError && error.code === "CONFLICT") {
          return this.patchDoc(path, fields);
        }
        throw error;
      }
    }
    const write: FirestoreWrite = {
      update: { name: this.docName(path), fields: encodeFields(fields) },
      ...(options?.mustNotExist ? { currentDocument: { exists: false } } : {}),
    };
    await this.commit([write]);
  }

  async patchDoc(path: string, fields: Record<string, unknown>): Promise<void> {
    await this.commit([
      {
        update: { name: this.docName(path), fields: encodeFields(fields) },
        updateMask: { fieldPaths: Object.keys(fields).filter((key) => fields[key] !== undefined) },
      },
    ]);
  }

  async delete(path: string): Promise<void> {
    return this.deleteDoc(path);
  }

  async getCollection(
    collectionId: string,
    options?: number | { limit?: number },
  ): Promise<
    Array<Record<string, unknown> & { id: string; __id: string; data: Record<string, unknown> }>
  > {
    return this.listDocs(collectionId, options);
  }

  async createDoc(path: string, fields: Record<string, unknown>): Promise<void> {
    return this.setDoc(path, fields, { mustNotExist: true });
  }

  async deleteDoc(path: string): Promise<void> {
    await this.commit([{ delete: this.docName(path) }]);
  }

  static async commit(writes: FirestoreWrite[], transaction?: string): Promise<void> {
    const fs = await Firestore.create();
    return fs.commit(writes, transaction);
  }

  async commit(writes: FirestoreWrite[], transaction?: string): Promise<void> {
    if (this.pg) return this.commitPostgres(writes, []);
    const response = await fetch(`${this.documentsUrl()}:commit`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ writes, ...(transaction ? { transaction } : {}) }),
    });
    if (!response.ok) {
      const body = (await response.json()) as { error?: { message?: string } };
      if (response.status === 409 || response.status === 412) {
        throw new ApiError(409, "CONFLICT", "A concurrent update conflicted; retry the request.");
      }
      throw new ApiError(502, "FIRESTORE_ERROR", body.error?.message ?? "Firestore write failed.");
    }
  }

  private async commitPostgres(writes: FirestoreWrite[], checks: PgCheck[]): Promise<void> {
    const pg = this.pg as PostgresDocumentStore;
    try {
      const converted = writes.map(convertWrite);
      const checked = new Set(checks.map((check) => check.path));
      const mergePaths = converted
        .filter((entry) => entry.needsExisting && !checked.has(entry.write.path))
        .map((entry) => entry.write.path);
      if (mergePaths.length > 0) {
        const present = await pg.getMany(mergePaths);
        const absent = mergePaths.filter((path) => !present.has(path));
        if (absent.length > 0) await hydrateFromFirestore(pg, absent);
      }
      await pg.commit(
        converted.map((entry) => entry.write),
        checks,
      );
    } catch (error) {
      throw toApiError(error);
    }
  }

  private async queryPostgres(
    collectionId: string,
    options?: {
      filters?: QueryFilter[] | undefined;
      orderByField?: string;
      descending?: boolean;
      limit?: number;
      startAfter?: { fieldValue: unknown; documentId: string };
    },
  ): Promise<Array<Record<string, unknown> & { __id: string }>> {
    const pg = this.pg as PostgresDocumentStore;
    const target = resolveFirestoreQueryTarget(collectionId);
    let afterPath: string | null = null;
    if (options?.startAfter && options.orderByField) {
      const raw = pathFromDocName(options.startAfter.documentId);
      afterPath = raw.includes("/") ? raw : `${collectionId}/${raw}`;
    }
    try {
      const rows = await pg.query(target.parentPath ?? "", target.collectionId, {
        filters: (options?.filters ?? []).map((filter) => ({
          keys: fieldKeys(filter.field),
          op: filter.op,
          value: filter.value === undefined ? null : filter.value,
        })),
        orderKeys: options?.orderByField ? fieldKeys(options.orderByField) : null,
        descending: options?.descending === true,
        limit: options?.limit ?? null,
        afterValue: afterPath ? options?.startAfter?.fieldValue : undefined,
        afterPath,
      });
      return rows.map((row) => ({ ...row.data, __id: row.id }));
    } catch (error) {
      throw toApiError(error);
    }
  }

  async query(
    collectionId: string,
    options?: {
      filters?: QueryFilter[] | undefined;
      orderByField?: string;
      descending?: boolean;
      limit?: number;
      startAfter?: { fieldValue: unknown; documentId: string };
    },
  ): Promise<Array<Record<string, unknown> & { __id: string }>> {
    if (this.pg) return this.queryPostgres(collectionId, options);
    const target = resolveFirestoreQueryTarget(collectionId);
    const queryUrl = target.parentPath
      ? `${this.documentsUrl()}/${target.parentPath}:runQuery`
      : `${this.documentsUrl()}:runQuery`;
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: target.collectionId }],
      ...(options?.limit ? { limit: options.limit } : {}),
    };
    if (options?.filters && options.filters.length > 0) {
      const filters = options.filters.map((filter) => ({
        fieldFilter: {
          field: { fieldPath: filter.field },
          op: filter.op,
          value: encodeValue(filter.value),
        },
      }));
      structuredQuery["where"] =
        filters.length === 1 ? filters[0] : { compositeFilter: { op: "AND", filters } };
    }
    if (options?.orderByField) {
      const direction = options.descending ? "DESCENDING" : "ASCENDING";
      structuredQuery["orderBy"] = [
        { field: { fieldPath: options.orderByField }, direction },
        { field: { fieldPath: "__name__" }, direction },
      ];
    }
    if (options?.startAfter && options.orderByField) {
      structuredQuery["startAt"] = {
        values: [
          encodeValue(options.startAfter.fieldValue),
          { referenceValue: this.docName(options.startAfter.documentId) },
        ],
        before: false,
      };
    }
    const response = await fetch(queryUrl, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ structuredQuery }),
    });
    const body = (await response.json()) as Array<{
      document?: { name: string; fields?: Record<string, FirestoreValue> };
      error?: { message?: string };
    }> & { error?: { message?: string } };
    if (!response.ok) {
      throw new ApiError(
        502,
        "FIRESTORE_ERROR",
        (body as { error?: { message?: string } }).error?.message ?? "Firestore query failed.",
      );
    }
    const rows: Array<Record<string, unknown> & { __id: string }> = [];
    for (const result of body) {
      if (result.document) {
        rows.push({
          ...decodeFields(result.document.fields ?? {}),
          __id: result.document.name.split("/").pop() ?? "",
        });
      }
    }
    return rows;
  }

  /**
   * Reads every matching document, page by page, so totals are exact instead of capped by a
   * single query limit. `complete` is false only when `maxDocs` was reached (a safety stop).
   */
  async queryAll(
    collectionId: string,
    options?: { filters?: QueryFilter[] | undefined; maxDocs?: number; pageSize?: number },
  ): Promise<{ rows: Array<Record<string, unknown> & { __id: string }>; complete: boolean }> {
    const maxDocs = options?.maxDocs ?? 200_000;
    const filters = options?.filters ?? [];
    if (this.pg) {
      const rows = await this.queryPostgres(collectionId, { filters, limit: maxDocs + 1 });
      return { rows: rows.slice(0, maxDocs), complete: rows.length <= maxDocs };
    }
    const pageSize = Math.min(Math.max(options?.pageSize ?? 1000, 1), 1000);
    const range = filters.find((f) => f.op !== "EQUAL" && f.op !== "ARRAY_CONTAINS");
    const target = resolveFirestoreQueryTarget(collectionId);
    const queryUrl = target.parentPath
      ? `${this.documentsUrl()}/${target.parentPath}:runQuery`
      : `${this.documentsUrl()}:runQuery`;
    const rows: Array<Record<string, unknown> & { __id: string }> = [];
    let cursor: { value: unknown; name: string } | null = null;
    for (;;) {
      const structuredQuery: Record<string, unknown> = {
        from: [{ collectionId: target.collectionId }],
        limit: pageSize,
        orderBy: [
          ...(range ? [{ field: { fieldPath: range.field }, direction: "ASCENDING" }] : []),
          { field: { fieldPath: "__name__" }, direction: "ASCENDING" },
        ],
      };
      if (filters.length > 0) {
        const encoded = filters.map((filter) => ({
          fieldFilter: {
            field: { fieldPath: filter.field },
            op: filter.op,
            value: encodeValue(filter.value),
          },
        }));
        structuredQuery["where"] =
          encoded.length === 1 ? encoded[0] : { compositeFilter: { op: "AND", filters: encoded } };
      }
      if (cursor) {
        structuredQuery["startAt"] = {
          values: [...(range ? [encodeValue(cursor.value)] : []), { referenceValue: cursor.name }],
          before: false,
        };
      }
      const response = await fetch(queryUrl, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ structuredQuery }),
      });
      const body = (await response.json()) as Array<{
        document?: { name: string; fields?: Record<string, FirestoreValue> };
      }> & { error?: { message?: string } };
      if (!response.ok) {
        throw new ApiError(
          502,
          "FIRESTORE_ERROR",
          (body as { error?: { message?: string } }).error?.message ?? "Firestore query failed.",
        );
      }
      let pageCount = 0;
      let last: { name: string; data: Record<string, unknown> } | null = null;
      for (const result of body) {
        if (!result.document) continue;
        pageCount += 1;
        const data = decodeFields(result.document.fields ?? {});
        last = { name: result.document.name, data };
        rows.push({ ...data, __id: result.document.name.split("/").pop() ?? "" });
        if (rows.length > maxDocs) return { rows: rows.slice(0, maxDocs), complete: false };
      }
      if (pageCount < pageSize || !last) break;
      cursor = { value: range ? last.data[range.field] : null, name: last.name };
    }
    return { rows, complete: true };
  }

  /**
   * Runs a read-modify-write Firestore transaction. Reads are validated on
   * commit, so concurrent writers cause a 409 the caller can retry.
   */
  async transact<T>(
    readPaths: string[],
    fn: (
      docs: Array<Record<string, unknown> | null>,
    ) => Promise<{ result: T; writes: FirestoreWrite[] }> | { result: T; writes: FirestoreWrite[] },
  ): Promise<T> {
    if (this.pg) {
      const pg = this.pg;
      let found: Map<string, { data: Record<string, unknown>; version: number }>;
      try {
        found = await pg.getMany(readPaths);
        const absent = readPaths.filter((path) => !found.has(path));
        if (absent.length > 0 && (await hydrateFromFirestore(pg, absent)) > 0) {
          found = await pg.getMany(readPaths);
        }
      } catch (error) {
        throw toApiError(error);
      }
      const docs = readPaths.map((path) => found.get(path)?.data ?? null);
      const { result, writes } = await fn(docs);
      await this.commitPostgres(
        writes,
        [...new Set(readPaths)].map((path) => ({ path, version: found.get(path)?.version ?? 0 })),
      );
      return result;
    }
    const begin = await fetch(`${this.documentsUrl()}:beginTransaction`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ options: { readWrite: {} } }),
    });
    const beginBody = (await begin.json()) as {
      transaction?: string;
      error?: { message?: string };
    };
    if (!begin.ok || !beginBody.transaction) {
      throw new ApiError(
        502,
        "FIRESTORE_ERROR",
        beginBody.error?.message ?? "Could not begin a Firestore transaction.",
      );
    }
    const transaction = beginBody.transaction;

    let docs: Array<Record<string, unknown> | null> = [];
    if (readPaths.length > 0) {
      const batchGet = await fetch(`${this.documentsUrl()}:batchGet`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          documents: readPaths.map((path) => this.docName(path)),
          transaction,
        }),
      });
      const batchBody = (await batchGet.json()) as FirestoreBatchGetEntry[] & {
        error?: { message?: string };
      };
      if (!batchGet.ok) {
        throw new ApiError(
          502,
          "FIRESTORE_ERROR",
          (batchBody as { error?: { message?: string } }).error?.message ??
            "Firestore transactional read failed.",
        );
      }
      docs = orderBatchGetDocuments(
        readPaths.map((path) => this.docName(path)),
        batchBody,
      );
    }

    const { result, writes } = await fn(docs);
    await this.commit(writes, transaction);
    return result;
  }
}
