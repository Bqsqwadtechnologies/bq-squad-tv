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
});
