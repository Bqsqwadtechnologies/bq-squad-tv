import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, decodeFields, Firestore } from "../firebase-admin";
import {
  calculateStorageGroupCap,
  getStoragePoolEntries,
  rebuildStoragePoolIndex,
  adjustPoolShardEntries,
  configuredBackblazeAccountCount,
  resetBackblazeSeedThrottle,
  seedBackblazeDestinations,
} from "./pool-index";

afterEach(() => vi.unstubAllEnvs());

function destination(id: string, usageBytes: number | null = 0) {
  return {
    __id: id,
    destinationId: id,
    providerType: "backblaze_b2",
    accountAlias: "Test account",
    secretPrefix: "STORAGE_B2_01",
    bucketName: "bucket-" + id,
    region: "us-west-004",
    purpose: "source_media",
    softCapBytes: 1_000,
    accountCapBytes: 500_000,
    dailyEgressCapBytes: null,
    priority: 100,
    enabled: true,
    paidEgressEnabled: false,
    freeEgressBudgetBytes: null,
    accountGroup: "b2:shared-account",
    mode: "active",
    replicaOf: null,
    usageBytes,
    usageSource: usageBytes === null ? null : "provider_listing",
    usageCheckedAt: usageBytes === null ? null : "2026-11-17T00:00:00.000Z",
    reservedBytes: 0,
    healthStatus: "healthy",
    healthCheckedAt: "2026-11-17T00:00:00.000Z",
  };
}

function fakeFirestore(
  rows: Array<Record<string, unknown>>,
  seed: Record<string, Record<string, unknown>> = {},
) {
  const documents = new Map<string, Record<string, unknown>>(Object.entries(seed));
  const writes: unknown[] = [];
  const fs = {
    async query(collection: string) {
      if (collection === "storageDestinations") return rows;
      return [...documents.entries()]
        .filter(([path]) => path.startsWith(collection + "/"))
        .map(([path, value]) => ({ ...value, __id: path.split("/").pop()! }));
    },
    async getDoc(path: string) {
      return documents.get(path) ?? null;
    },
    async setDoc(path: string, value: Record<string, unknown>) {
      documents.set(path, value);
    },
    docName(path: string) {
      return "projects/test/databases/(default)/documents/" + path;
    },
    async commit(batch: Array<Record<string, unknown>>) {
      writes.push(...batch);
      for (const write of batch) {
        if ("delete" in write) {
          const name = String(write["delete"]);
          documents.delete(name.split("/documents/").pop()!);
          continue;
        }
        const update = write["update"] as { name: string; fields: Record<string, never> };
        const path = update.name.split("/documents/").pop()!;
        documents.set(path, decodeFields(update.fields as never));
      }
    },
  };
  return { fs: fs as unknown as Firestore, documents, writes };
}

describe("compact storage pool index", () => {
  it("shards 400 eligible destinations into documents of at most 200 entries", async () => {
    vi.stubEnv("STORAGE_B2_01_KEY_ID", "key-id");
    vi.stubEnv("STORAGE_B2_01_APP_KEY", "app-key");
    vi.stubEnv("STORAGE_B2_01_BUCKET_ID", "bucket-id");
    vi.stubEnv("STORAGE_B2_01_ENDPOINT", "https://s3.us-west-004.backblazeb2.com");
    const { fs, documents } = fakeFirestore(
      Array.from({ length: 400 }, (_, i) => destination("b2-" + String(i + 1).padStart(3, "0"))),
    );
    const result = await rebuildStoragePoolIndex(fs, ["source_media"]);
    expect(result.destinationCount).toBe(400);
    expect(result.eligibleCount).toBe(400);
    expect(result.shardCount).toBe(2);
    const first = documents.get("storagePool/source_media__000");
    const second = documents.get("storagePool/source_media__001");
    expect((first?.["entries"] as unknown[]).length).toBe(200);
    expect((second?.["entries"] as unknown[]).length).toBe(200);
    expect(await getStoragePoolEntries(fs, "source_media")).toHaveLength(400);
  });

  it("uses the lower remaining daily headroom when building HLS routing entries", async () => {
    vi.stubEnv("STORAGE_B2_01_KEY_ID", "key-id");
    vi.stubEnv("STORAGE_B2_01_APP_KEY", "app-key");
    vi.stubEnv("STORAGE_B2_01_BUCKET_ID", "bucket-id");
    vi.stubEnv("STORAGE_B2_01_ENDPOINT", "https://s3.us-west-004.backblazeb2.com");
    const hlsDestination = {
      ...destination("b2-hls", 10),
      purpose: "hls_streaming",
      freeEgressBudgetBytes: 1_000,
      dailyEgressCapBytes: 100,
    };
    const { fs, documents } = fakeFirestore([hlsDestination], {
      "storageEgressState/b2%3Ashared-account": {
        monthKey: "2026-11",
        monthExpectedBytes: 200,
        dayKey: new Date().toISOString().slice(0, 10),
        dayExpectedBytes: 95,
      },
    });
    const result = await rebuildStoragePoolIndex(fs, ["hls_streaming"]);
    expect(result.eligibleCount).toBe(1);
    const entry = (
      documents.get("storagePool/hls_streaming__000")?.["entries"] as Array<Record<string, unknown>>
    )[0];
    expect(entry?.["egressHeadroomBytes"]).toBe(5);
  });

  it("excludes unknown usage from the compact pool", async () => {
    vi.stubEnv("STORAGE_B2_01_KEY_ID", "key-id");
    vi.stubEnv("STORAGE_B2_01_APP_KEY", "app-key");
    vi.stubEnv("STORAGE_B2_01_BUCKET_ID", "bucket-id");
    vi.stubEnv("STORAGE_B2_01_ENDPOINT", "https://s3.us-west-004.backblazeb2.com");
    const { fs } = fakeFirestore([destination("b2-known", 10), destination("b2-unknown", null)]);
    const result = await rebuildStoragePoolIndex(fs, ["source_media"]);
    expect(result.eligibleCount).toBe(0);
    expect(await getStoragePoolEntries(fs, "source_media")).toEqual([]);
  });

  it("applies one conservative capacity cap across buckets sharing an account", () => {
    expect(
      calculateStorageGroupCap([
        { softCapBytes: 4_500_000_000, accountCapBytes: 4_500_000_000 },
        { softCapBytes: 4_500_000_000, accountCapBytes: 4_500_000_000 },
        { softCapBytes: 4_500_000_000, accountCapBytes: 4_500_000_000 },
      ]),
    ).toBe(4_500_000_000);
    expect(
      calculateStorageGroupCap([
        { softCapBytes: 4_500_000_000, accountCapBytes: 4_500_000_000 },
        { softCapBytes: 4_500_000_000, accountCapBytes: 5_000_000_000 },
      ]),
    ).toBeNull();
  });

  it("adjusts only the selected destination entry and marks it full at zero", () => {
    const entries = [
      {
        id: "b2-one",
        priority: 1,
        freeBytes: 100,
        groupId: "b2:a",
        egressHeadroomBytes: null,
        state: "eligible",
      },
      {
        id: "b2-two",
        priority: 1,
        freeBytes: 200,
        groupId: "b2:a",
        egressHeadroomBytes: null,
        state: "eligible",
      },
    ];
    expect(adjustPoolShardEntries(entries, "b2-one", -100)).toEqual([
      { ...entries[0], freeBytes: 0, state: "full" },
      entries[1],
    ]);
  });
});

describe("Backblaze auto-registration", () => {
  function b2Responses(bucketId: string, bucketName: string) {
    return [
      new Response(
        JSON.stringify({
          apiUrl: "https://api004.backblazeb2.com",
          authorizationToken: "session",
          accountId: "account",
        }),
        { status: 200 },
      ),
      new Response(JSON.stringify({ buckets: [{ bucketId, bucketName }] }), { status: 200 }),
    ];
  }

  it("counts configured accounts from both secret naming styles", () => {
    expect(
      configuredBackblazeAccountCount({
        STORAGE_B2_01_KEY_ID: "a",
        STORAGE_B2_NN02_KEY_ID: "b",
        STORAGE_B2_NN03_KEY_ID: " ",
        STORAGE_B2_NN04_APP_KEY: "c",
      }),
    ).toBe(2);
  });

  it("registers every missing bucket even when one is already registered", async () => {
    resetBackblazeSeedThrottle();
    const originalFetch = globalThis.fetch;
    // Accounts are looked up concurrently, so answer each request by what it asks for rather
    // than by call order.
    const buckets: Record<string, string> = {
      "bucket-01": "Bq-sqwad-all",
      "bucket-02": "bq-sqwad-series",
    };
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (!init?.body) return b2Responses("unused", "unused")[0];
      const { bucketId } = JSON.parse(String(init.body)) as { bucketId: string };
      return b2Responses(bucketId, buckets[bucketId] ?? "")[1];
    });
    vi.stubGlobal("fetch", fetchMock);
    const { fs, documents } = fakeFirestore([], {
      "storageDestinations/b2-bucket-01": { usageBytes: 123, updatedBy: "owner" },
    });
    const originalCommit = fs.commit.bind(fs);
    (fs as unknown as { commit: typeof fs.commit }).commit = async (writes) => {
      const name = (writes[0] as { update?: { name: string } }).update?.name ?? "";
      if (documents.has(name.split("/documents/").pop()!))
        throw new ApiError(409, "CONFLICT", "exists");
      return originalCommit(writes);
    };
    try {
      const seeded = await seedBackblazeDestinations(fs, {
        STORAGE_B2_NN01_KEY_ID: "k1",
        STORAGE_B2_NN01_APP_KEY: "a1",
        STORAGE_B2_NN01_BUCKET_ID: "bucket-01",
        STORAGE_B2_NN01_ENDPOINT: "s3.ca-east-006.backblazeb2.com",
        STORAGE_B2_NN02_KEY_ID: "k2",
        STORAGE_B2_NN02_APP_KEY: "a2",
        STORAGE_B2_NN02_BUCKET_ID: "bucket-02",
        STORAGE_B2_NN02_ENDPOINT: "https://s3.us-east-005.backblazeb2.com",
      });
      expect(seeded).toBe(1);
      expect(documents.get("storageDestinations/b2-bucket-01")).toEqual({
        usageBytes: 123,
        updatedBy: "owner",
      });
      expect(documents.get("storageDestinations/b2-bucket-02")?.["bucketName"]).toBe(
        "bq-sqwad-series",
      );
      expect(documents.get("storageDestinations/b2-bucket-02")?.["priority"]).toBe(10);
    } finally {
      vi.stubGlobal("fetch", originalFetch);
      resetBackblazeSeedThrottle();
    }
  });
});
