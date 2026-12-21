// Postgres (Lovable Cloud) document store that replaces Firestore for all
// server data. It keeps the exact Firestore document model the app already
// uses (paths like `wallets/{uid}`), so every route keeps working unchanged.
// Firebase Authentication is untouched; only data moves to Postgres.
//
// Schema: docs/database/postgres-document-store.sql (table `fs_documents`
// and the `fs_*` functions). Until that schema exists, the app keeps using
// Firestore automatically, so deploying this code never breaks the site.

import type { SupabaseClient } from "@supabase/supabase-js";

export type PgDoc = { path: string; data: Record<string, unknown>; version: number };

export type PgMaskEntry = { keys: string[]; value?: unknown; remove?: boolean };

export type PgWrite =
  | {
      op: "set";
      path: string;
      parent: string;
      collection: string;
      id: string;
      data: Record<string, unknown>;
      mask: PgMaskEntry[] | null;
      exists: boolean | null;
    }
  | { op: "delete"; path: string; exists: boolean | null }
  | {
      op: "transform";
      path: string;
      parent: string;
      collection: string;
      id: string;
      transforms: Array<{ keys: string[]; increment?: string; serverTime?: boolean }>;
    };

export type PgCheck = { path: string; version: number };

export type PgQueryFilter = { keys: string[]; op: string; value: unknown };

export type PgQueryOptions = {
  filters?: PgQueryFilter[];
  orderKeys?: string[] | null;
  descending?: boolean;
  limit?: number | null;
  afterValue?: unknown;
  afterPath?: string | null;
};

export class DocumentStoreError extends Error {
  constructor(
    public readonly kind: "conflict" | "unavailable" | "failed",
    message: string,
    public readonly pgCode?: string,
  ) {
    super(message);
  }
}

/** Splits `a/b/c/d` into parent `a/b`, collection `c`, id `d`. */
export function splitDocPath(path: string): { parent: string; collection: string; id: string } {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  if (segments.length < 2 || segments.length % 2 !== 0) {
    throw new DocumentStoreError("failed", `Invalid document path: ${path}`);
  }
  return {
    parent: segments.slice(0, -2).join("/"),
    collection: segments[segments.length - 2] as string,
    id: segments[segments.length - 1] as string,
  };
}

/** Converts a Firestore resource name into a document path. */
export function pathFromDocName(name: string): string {
  const marker = "/documents/";
  const index = name.indexOf(marker);
  return index >= 0 ? name.slice(index + marker.length) : name;
}

/** Firestore field paths use dots for nesting. */
export function fieldKeys(fieldPath: string): string[] {
  return fieldPath
    .split(".")
    .map((key) => key.replace(/^`|`$/g, ""))
    .filter((key) => key.length > 0);
}

export function readNested(data: Record<string, unknown>, fieldPath: string): unknown {
  if (Object.prototype.hasOwnProperty.call(data, fieldPath)) return data[fieldPath];
  let current: unknown = data;
  for (const key of fieldKeys(fieldPath)) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

const PAGE_SIZE = 1000;

function mapError(error: { code?: string; message?: string } | null): DocumentStoreError {
  const code = error?.code ?? "";
  const message = error?.message ?? "Database request failed.";
  if (code === "P0409" || message.includes("fs_conflict")) {
    return new DocumentStoreError("conflict", message, code);
  }
  if (
    code === "PGRST202" ||
    code === "PGRST205" ||
    code === "42P01" ||
    code === "42883" ||
    /does not exist|Could not find the function/i.test(message)
  ) {
    return new DocumentStoreError("unavailable", message, code);
  }
  return new DocumentStoreError("failed", message, code);
}

export class PostgresDocumentStore {
  constructor(private readonly client: SupabaseClient) {}

  static async create(): Promise<PostgresDocumentStore> {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return new PostgresDocumentStore(supabaseAdmin as unknown as SupabaseClient);
  }

  /** Cheap probe used to detect whether the schema has been applied. */
  async probe(): Promise<void> {
    const { error } = await this.client.rpc("fs_get_many", { p_paths: [] });
    if (error) throw mapError(error);
  }

  async getMany(paths: string[]): Promise<Map<string, PgDoc>> {
    const found = new Map<string, PgDoc>();
    const unique = [...new Set(paths)];
    for (let start = 0; start < unique.length; start += PAGE_SIZE) {
      const chunk = unique.slice(start, start + PAGE_SIZE);
      const { data, error } = await this.client.rpc("fs_get_many", { p_paths: chunk });
      if (error) throw mapError(error);
      for (const row of (data ?? []) as Array<{
        path: string;
        data: Record<string, unknown> | null;
        version: number | string;
      }>) {
        found.set(row.path, {
          path: row.path,
          data: row.data ?? {},
          version: Number(row.version),
        });
      }
    }
    return found;
  }

  async get(path: string): Promise<PgDoc | null> {
    return (await this.getMany([path])).get(path) ?? null;
  }

  async commit(writes: PgWrite[], checks: PgCheck[] = []): Promise<void> {
    if (writes.length === 0 && checks.length === 0) return;
    const { error } = await this.client.rpc("fs_commit", { p_writes: writes, p_checks: checks });
    if (error) throw mapError(error);
  }

  async query(
    parent: string,
    collection: string,
    options: PgQueryOptions = {},
  ): Promise<Array<{ path: string; id: string; data: Record<string, unknown> }>> {
    const wanted = options.limit && options.limit > 0 ? options.limit : Number.POSITIVE_INFINITY;
    const rows: Array<{ path: string; id: string; data: Record<string, unknown> }> = [];
    const orderKeys = options.orderKeys && options.orderKeys.length > 0 ? options.orderKeys : null;
    let afterValue: unknown = options.afterValue;
    let afterPath: string | null = options.afterPath ?? null;
    let hasCursor = afterPath !== null;
    for (;;) {
      const pageLimit = Math.min(PAGE_SIZE, wanted - rows.length);
      const { data, error } = await this.client.rpc("fs_query", {
        p_parent: parent,
        p_collection: collection,
        p_filters: options.filters ?? [],
        p_order_keys: orderKeys,
        p_descending: options.descending === true,
        p_limit: pageLimit,
        p_after_value: hasCursor && orderKeys ? (afterValue ?? null) : null,
        p_after_path: hasCursor ? afterPath : null,
      });
      if (error) throw mapError(error);
      const page = (data ?? []) as Array<{
        path: string;
        doc_id: string;
        data: Record<string, unknown> | null;
      }>;
      for (const row of page) rows.push({ path: row.path, id: row.doc_id, data: row.data ?? {} });
      if (page.length < pageLimit || rows.length >= wanted) break;
      const last = page[page.length - 1] as { path: string; data: Record<string, unknown> | null };
      afterPath = last.path;
      afterValue = orderKeys ? readNested(last.data ?? {}, orderKeys.join(".")) : null;
      hasCursor = true;
    }
    return rows;
  }

  async tombstoned(paths: string[]): Promise<Set<string>> {
    if (paths.length === 0) return new Set();
    const { data, error } = await this.client.rpc("fs_tombstoned", { p_paths: paths });
    if (error) throw mapError(error);
    return new Set(
      ((data ?? []) as unknown[]).map((row) =>
        typeof row === "string"
          ? row
          : String((row as Record<string, unknown>)["fs_tombstoned"] ?? ""),
      ),
    );
  }

  /** Inserts documents only where Postgres has none yet. Returns inserted count. */
  async importMany(docs: Array<{ path: string; data: Record<string, unknown> }>): Promise<number> {
    if (docs.length === 0) return 0;
    const payload = docs.map((doc) => ({
      ...splitDocPath(doc.path),
      path: doc.path,
      data: doc.data,
    }));
    const { data, error } = await this.client.rpc("fs_import_many", { p_docs: payload });
    if (error) throw mapError(error);
    return Number(data ?? 0);
  }
}
