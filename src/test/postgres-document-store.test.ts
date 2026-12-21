// Exercises the Firestore-compatible API against a real Postgres that has
// docs/database/postgres-document-store.sql applied. Runs only when
// PG_DOCUMENT_STORE_TEST_PSQL is set (a psql command line), e.g.
//   PG_DOCUMENT_STORE_TEST_PSQL="psql -h /tmp/pg -p 54329 -U postgres"
import { execFileSync } from "node:child_process";
import { describe, expect, it, beforeAll, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PostgresDocumentStore } from "@/lib/server/postgres-document-store";

const PSQL = process.env["PG_DOCUMENT_STORE_TEST_PSQL"];

const SIGNATURES: Record<string, string[]> = {
  fs_get_many: ["p_paths:text[]"],
  fs_tombstoned: ["p_paths:text[]"],
  fs_commit: ["p_writes:jsonb", "p_checks:jsonb"],
  fs_import_many: ["p_docs:jsonb"],
  fs_query: [
    "p_parent:text",
    "p_collection:text",
    "p_filters:jsonb",
    "p_order_keys:text[]",
    "p_descending:boolean",
    "p_limit:integer",
    "p_after_value:jsonb",
    "p_after_path:text",
  ],
};

function sqlLiteral(value: unknown, type: string): string {
  if (value === null || value === undefined) return `null::${type}`;
  if (type === "jsonb") return `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
  if (type === "text[]") {
    const items = (value as string[]).map((item) => `'${item.replace(/'/g, "''")}'`);
    return `array[${items.join(",")}]::text[]`;
  }
  if (type === "text") return `'${String(value).replace(/'/g, "''")}'`;
  return `${String(value)}::${type}`;
}

function fakeClient(): SupabaseClient {
  const [bin, ...baseArgs] = (PSQL as string).split(" ");
  return {
    rpc: async (name: string, args: Record<string, unknown>) => {
      const params = (SIGNATURES[name] ?? []).map((sig) => {
        const [key, type] = sig.split(":") as [string, string];
        return `${key} => ${sqlLiteral(args[key], type)}`;
      });
      const sql = `select coalesce(json_agg(r), '[]'::json) from ${name}(${params.join(", ")}) r`;
      try {
        const out = execFileSync(bin as string, [...baseArgs, "-At", "-c", sql], {
          encoding: "utf8",
        });
        const rows = JSON.parse(out.trim() || "[]") as unknown[];
        if (name === "fs_import_many") return { data: rows[0], error: null };
        if (name === "fs_commit") return { data: null, error: null };
        return { data: rows, error: null };
      } catch (error) {
        const stderr = String((error as { stderr?: string }).stderr ?? error);
        return {
          data: null,
          error: { code: stderr.includes("fs_conflict") ? "P0409" : "XX000", message: stderr },
        };
      }
    },
  } as unknown as SupabaseClient;
}

describe.skipIf(!PSQL)("Postgres document store (live SQL)", () => {
  let Firestore: typeof import("@/lib/server/firebase-admin").Firestore;
  const prefix = `t${Date.now()}`;

  beforeAll(async () => {
    process.env["SUPABASE_URL"] = "http://local";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "local";
    process.env["DOCUMENT_STORE_FALLBACK"] = "off";
    vi.spyOn(PostgresDocumentStore, "create").mockResolvedValue(
      new PostgresDocumentStore(fakeClient()),
    );
    const mod = await import("@/lib/server/firebase-admin");
    mod.resetDocumentBackendForTests();
    Firestore = mod.Firestore;
  });

  it("selects Postgres and round-trips set / merge / patch / delete", async () => {
    const fs = await Firestore.create();
    expect(fs.backend).toBe("postgres");
    const path = `${prefix}wallets/u1`;
    await fs.setDoc(path, { balanceMinor: "1000", currency: "NGN", nested: { a: 1 } });
    expect(await fs.getDoc(path)).toEqual({
      balanceMinor: "1000",
      currency: "NGN",
      nested: { a: 1 },
    });
    await fs.patchDoc(path, { balanceMinor: "900" });
    await fs.set(path, { lastSeen: "x" }, { merge: true });
    expect(await fs.getDoc(path)).toEqual({
      balanceMinor: "900",
      currency: "NGN",
      nested: { a: 1 },
      lastSeen: "x",
    });
    await expect(fs.createDoc(path, { a: 1 })).rejects.toMatchObject({ code: "CONFLICT" });
    await fs.deleteDoc(path);
    expect(await fs.getDoc(path)).toBeNull();
  });

  it("supports increments and server timestamps", async () => {
    const fs = await Firestore.create();
    const path = `${prefix}titles/t1`;
    const transform = (n: string) => ({
      transform: {
        document: fs.docName(path),
        fieldTransforms: [
          { fieldPath: "viewsCount", increment: { integerValue: n } },
          { fieldPath: "touchedAt", setToServerValue: "REQUEST_TIME" },
        ],
      },
    });
    await fs.commit([transform("1")]);
    await fs.commit([transform("2")]);
    const doc = await fs.getDoc(path);
    expect(doc?.["viewsCount"]).toBe(3);
    expect(typeof doc?.["touchedAt"]).toBe("string");
  });

  it("queries with filters, ordering, limits and cursors like Firestore", async () => {
    const fs = await Firestore.create();
    const col = `${prefix}ledger`;
    for (let i = 1; i <= 5; i++) {
      await fs.setDoc(`${col}/e${i}`, {
        uid: i % 2 === 0 ? "even" : "odd",
        createdAt: `2026-01-0${i}T00:00:00Z`,
        amount: i * 10,
        tags: i === 3 ? ["special"] : [],
      });
    }
    const odd = await fs.query(col, {
      filters: [{ field: "uid", op: "EQUAL", value: "odd" }],
      orderByField: "createdAt",
      descending: true,
    });
    expect(odd.map((row) => row.__id)).toEqual(["e5", "e3", "e1"]);
    const page2 = await fs.query(col, {
      orderByField: "createdAt",
      descending: true,
      limit: 2,
      startAfter: { fieldValue: "2026-01-04T00:00:00Z", documentId: "e4" },
    });
    expect(page2.map((row) => row.__id)).toEqual(["e3", "e2"]);
    const big = await fs.query(col, {
      filters: [{ field: "amount", op: "GREATER_THAN", value: 30 }],
    });
    expect(big.map((row) => row.__id).sort()).toEqual(["e4", "e5"]);
    const special = await fs.query(col, {
      filters: [{ field: "tags", op: "ARRAY_CONTAINS", value: "special" }],
    });
    expect(special.map((row) => row.__id)).toEqual(["e3"]);
    const sub = `${col}/e1/notes`;
    await fs.setDoc(`${sub}/n1`, { text: "hi" });
    expect((await fs.query(sub)).map((row) => row.__id)).toEqual(["n1"]);
  });

  it("detects concurrent transaction conflicts", async () => {
    const fs = await Firestore.create();
    const path = `${prefix}wallets/race`;
    await fs.setDoc(path, { balanceMinor: "100" });
    await expect(
      fs.transact([path], async ([doc]) => {
        await fs.patchDoc(path, { balanceMinor: "50" });
        return {
          result: null,
          writes: [
            {
              update: {
                name: fs.docName(path),
                fields: {
                  balanceMinor: { stringValue: String(Number(doc?.["balanceMinor"]) - 10) },
                },
              },
              updateMask: { fieldPaths: ["balanceMinor"] },
            },
          ],
        };
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const ok = await fs.transact([path], ([doc]) => ({
      result: doc?.["balanceMinor"],
      writes: [
        {
          update: { name: fs.docName(path), fields: { balanceMinor: { stringValue: "40" } } },
          updateMask: { fieldPaths: ["balanceMinor"] },
        },
      ],
    }));
    expect(ok).toBe("50");
    expect((await fs.getDoc(path))?.["balanceMinor"]).toBe("40");
  });

  it("copies Firestore data into Postgres without overwriting newer records", async () => {
    const mod = await import("@/lib/server/firebase-admin");
    const sync = await import("@/lib/server/document-store-sync");
    const fs = await mod.Firestore.create();
    const root = "projects/p/databases/(default)/documents";
    const legacy = {
      legacyDocumentsUrl: () => root,
      legacyHeaders: () => ({}),
    } as unknown as import("@/lib/server/firebase-admin").Firestore;
    vi.spyOn(mod.Firestore, "createLegacy").mockResolvedValue(legacy);
    const docs: Record<string, Array<{ name: string; fields: Record<string, unknown> }>> = {
      [`${prefix}movies`]: [
        { name: `${root}/${prefix}movies/m1`, fields: { title: { stringValue: "Old title" } } },
        { name: `${root}/${prefix}movies/m2`, fields: { title: { stringValue: "Second" } } },
      ],
      heartbeats: [
        {
          name: `${root}/${prefix}sessions/s1/heartbeats/1`,
          fields: { seq: { integerValue: "1" } },
        },
      ],
    };
    await fs.setDoc(`${prefix}movies/m1`, { title: "New title" });
    const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}") as {
        structuredQuery?: { from: Array<{ collectionId: string }>; select?: unknown };
      };
      if (url.endsWith(":listCollectionIds")) {
        return new Response(
          JSON.stringify({
            collectionIds: url === `${root}:listCollectionIds` ? [`${prefix}movies`] : [],
          }),
        );
      }
      const id = body.structuredQuery?.from[0]?.collectionId ?? "";
      if (body.structuredQuery?.select) return new Response(JSON.stringify([]));
      return new Response(JSON.stringify((docs[id] ?? []).map((document) => ({ document }))));
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const state = await sync.runSyncStep({ reset: true, budgetMs: 10_000 });
      expect(state.status).toBe("done");
      expect(state.completed).toBe(true);
      expect(await fs.getDoc(`${prefix}movies/m1`)).toEqual({ title: "New title" });
      expect(await fs.getDoc(`${prefix}movies/m2`)).toEqual({ title: "Second" });
      expect(await fs.getDoc(`${prefix}sessions/s1/heartbeats/1`)).toEqual({ seq: 1 });
      const status = await sync.getSyncStatus();
      expect(status.backend).toBe("postgres");
      expect(status.state.completed).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      await fs.deleteDoc(mod.MIGRATION_STATE_PATH);
    }
  });

  it("copies a missing document from Firestore on first read and survives quota errors", async () => {
    const mod = await import("@/lib/server/firebase-admin");
    process.env["DOCUMENT_STORE_FALLBACK"] = "on";
    process.env["FIREBASE_SERVICE_ACCOUNT_JSON"] = JSON.stringify({
      client_email: "x@example.com",
      private_key: "k",
      project_id: "p",
    });
    mod.resetDocumentBackendForTests();
    const legacyGet = vi.fn(async (path: string): Promise<Record<string, unknown> | null> =>
      path.endsWith("/legacy") ? { balanceMinor: "777", currency: "NGN" } : null,
    );
    vi.spyOn(mod.Firestore, "createLegacy").mockResolvedValue({
      getDoc: legacyGet,
    } as unknown as import("@/lib/server/firebase-admin").Firestore);
    try {
      const fs = await mod.Firestore.create();
      const path = `${prefix}wallets/legacy`;
      expect(await fs.getDoc(path)).toEqual({ balanceMinor: "777", currency: "NGN" });
      // second read is served from Postgres, not Firestore
      expect(await fs.getDoc(path)).toEqual({ balanceMinor: "777", currency: "NGN" });
      expect(legacyGet).toHaveBeenCalledTimes(1);
      // a patch on a Firestore-only wallet keeps the old balance
      const other = `${prefix}wallets/legacy2`;
      legacyGet.mockImplementationOnce(async () => ({ balanceMinor: "500" }));
      await fs.patchDoc(other, { lastSeen: "now" });
      expect(await fs.getDoc(other)).toEqual({ balanceMinor: "500", lastSeen: "now" });
      // Firestore quota failure never breaks the request
      legacyGet.mockRejectedValueOnce(new Error("Quota exceeded"));
      expect(await fs.getDoc(`${prefix}wallets/none`)).toBeNull();
    } finally {
      process.env["DOCUMENT_STORE_FALLBACK"] = "off";
      delete process.env["FIREBASE_SERVICE_ACCOUNT_JSON"];
      mod.resetDocumentBackendForTests();
    }
  });
});
