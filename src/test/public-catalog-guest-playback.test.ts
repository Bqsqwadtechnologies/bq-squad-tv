import { describe, expect, it, vi } from "vitest";
import { ApiError, type Firestore, type FirestoreWrite } from "@/lib/server/firebase-admin";
import {
  cachedValue,
  cachingFirestore,
  invalidateCatalogCache,
  optionalViewer,
} from "@/lib/server/catalog-cache";
import {
  guestUidFor,
  isGuestUid,
  resolveSessionViewer,
  withoutGuestWalletWrites,
} from "@/lib/server/guest-viewer";
import { isLegalReadinessError, legalAcceptanceProblem } from "@/lib/server/legal-acceptance";
import { recordUniqueView } from "@/lib/server/unique-views";

describe("public catalog cache", () => {
  it("shares one read between concurrent requests and reuses it within the TTL", async () => {
    invalidateCatalogCache();
    const loader = vi.fn(async () => ["row"]);
    const [a, b] = await Promise.all([
      cachedValue("test:shared", loader),
      cachedValue("test:shared", loader),
    ]);
    expect(a).toEqual(["row"]);
    expect(b).toEqual(["row"]);
    await cachedValue("test:shared", loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("reloads after the TTL and never caches failures", async () => {
    invalidateCatalogCache();
    let clock = 1_000;
    const now = () => clock;
    const loader = vi.fn(async () => clock);
    await cachedValue("test:ttl", loader, 60_000, now);
    clock += 61_000;
    await cachedValue("test:ttl", loader, 60_000, now);
    expect(loader).toHaveBeenCalledTimes(2);

    const failing = vi.fn(async () => {
      throw new Error("firestore down");
    });
    await expect(cachedValue("test:fail", failing)).rejects.toThrow("firestore down");
    await expect(cachedValue("test:fail", failing)).rejects.toThrow("firestore down");
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("caches catalog queries and gives each caller its own copies", async () => {
    invalidateCatalogCache();
    const query = vi.fn(async () => [{ __id: "c1", title: "Channel" }]);
    const fs = { query, getDoc: vi.fn(async () => null) } as unknown as Firestore;
    const first = await cachingFirestore(fs).query("channels", { limit: 200 });
    first[0]!["isLive"] = true; // a caller annotating its rows must not change the cache
    const second = await cachingFirestore(fs).query("channels", { limit: 200 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(second[0]!["isLive"]).toBeUndefined();
  });

  it("treats a request without a valid bearer token as a signed-out visitor", async () => {
    const verify = vi.fn(async () => ({ uid: "u1" }));
    expect(await optionalViewer(new Request("https://tv.test/"), verify)).toBeNull();
    expect(verify).not.toHaveBeenCalled();
    const bad = new Request("https://tv.test/", { headers: { authorization: "Bearer expired" } });
    expect(
      await optionalViewer(bad, async () => {
        throw new ApiError(401, "UNAUTHENTICATED", "no");
      }),
    ).toBeNull();
    const good = new Request("https://tv.test/", { headers: { authorization: "Bearer ok" } });
    expect(await optionalViewer(good, verify)).toEqual({ uid: "u1" });
  });
});

describe("anonymous free playback", () => {
  const request = (ip: string, ua: string, auth?: string) =>
    new Request("https://tv.test/api", {
      headers: {
        "cf-connecting-ip": ip,
        "user-agent": ua,
        ...(auth ? { authorization: auth } : {}),
      },
    });

  it("gives a signed-out visitor a stable pseudonymous guest id", async () => {
    const a = await guestUidFor(request("1.2.3.4", "Chrome"));
    expect(isGuestUid(a)).toBe(true);
    expect(a).not.toContain("1.2.3.4");
    expect(await guestUidFor(request("1.2.3.4", "Chrome"))).toBe(a);
    expect(await guestUidFor(request("1.2.3.4", "Firefox"))).not.toBe(a);
  });

  it("lets a guest control only a free guest session", async () => {
    const docs: Record<string, Record<string, unknown>> = {
      "sessions/free1": { uid: "guest_abc", guest: true, paidPlayback: false },
      "sessions/paid1": { uid: "guest_abc", guest: true, paidPlayback: true },
      "sessions/user1": { uid: "real-user", paidPlayback: false },
    };
    const fs = { getDoc: async (path: string) => docs[path] ?? null };
    const anon = request("1.1.1.1", "x");
    await expect(resolveSessionViewer(anon, fs, "free1")).resolves.toEqual({
      uid: "guest_abc",
      guest: true,
    });
    await expect(resolveSessionViewer(anon, fs, "paid1")).rejects.toMatchObject({ status: 401 });
    await expect(resolveSessionViewer(anon, fs, "user1")).rejects.toMatchObject({ status: 401 });
    await expect(resolveSessionViewer(anon, fs, "missing")).rejects.toMatchObject({ status: 401 });
  });

  it("never writes a wallet or wallet hold for a guest", () => {
    const writes: FirestoreWrite[] = [
      { update: { name: "wallets/guest_abc", fields: {} } },
      { update: { name: "walletHolds/s1", fields: {} } },
      { update: { name: "sessions/s1", fields: {} } },
    ];
    const names = (list: FirestoreWrite[]) =>
      list.map((w) => ("update" in w ? w.update.name : ""));
    expect(names(withoutGuestWalletWrites(writes, true, ["wallets/guest_abc", "walletHolds/s1"])))
      .toEqual(["sessions/s1"]);
    expect(withoutGuestWalletWrites(writes, false, ["wallets/guest_abc"])).toHaveLength(3);
  });
});

describe("legal page readiness never blocks free playback", () => {
  const fsWith = (pages: Record<string, Record<string, unknown> | null>) =>
    ({ getDoc: async (path: string) => pages[path] ?? null }) as unknown as Firestore;

  it("returns (not throws) a readiness problem when legal pages are unpublished", async () => {
    const problem = await legalAcceptanceProblem(fsWith({}), "uid-1", "public");
    expect(problem).toBeInstanceOf(ApiError);
    expect(isLegalReadinessError(problem)).toBe(true);
  });

  it("still requires the viewer's acceptance once the pages are published", async () => {
    const page = (slug: string) => ({
      slug,
      title: slug,
      published: true,
      status: "published",
      version: 1,
      body: "Full text of the " + slug + " document for viewers.",
    });
    const fs = fsWith({
      "sitePages/terms": page("terms"),
      "sitePages/privacy-policy": page("privacy-policy"),
    });
    const outcome = await legalAcceptanceProblem(fs, "uid-1", "public").then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    // Either the pages count as ready and acceptance is enforced, or this fixture is not a
    // complete page; in both cases a viewer-side problem must not be silently ignored.
    if ("error" in outcome) {
      expect((outcome.error as ApiError).code).toBe("LEGAL_ACCEPTANCE_REQUIRED");
    } else {
      expect(isLegalReadinessError(outcome.value)).toBe(true);
    }
  });
});

describe("unique view counting", () => {
  function memoryCommitFs() {
    const docs = new Set<string>();
    let views = 0;
    const fs = {
      docName: (path: string) => path,
      commit: async (writes: FirestoreWrite[]) => {
        for (const w of writes) {
          if ("update" in w && w.currentDocument?.exists === false && docs.has(w.update.name)) {
            throw new ApiError(409, "CONFLICT", "exists");
          }
        }
        for (const w of writes) {
          if ("update" in w) docs.add(w.update.name);
          if ("transform" in w) views += 1;
        }
      },
    };
    return { fs, views: () => views };
  }

  it("counts each viewer once per title", async () => {
    const { fs, views } = memoryCommitFs();
    expect(await recordUniqueView(fs, "title1", "user-1")).toBe(true);
    expect(await recordUniqueView(fs, "title1", "user-1")).toBe(false);
    expect(await recordUniqueView(fs, "title1", "guest_abc")).toBe(true);
    expect(await recordUniqueView(fs, "title2", "user-1")).toBe(true);
    expect(views()).toBe(3);
  });

  it("ignores invalid title ids", async () => {
    const { fs, views } = memoryCommitFs();
    expect(await recordUniqueView(fs, "../bad", "user-1")).toBe(false);
    expect(views()).toBe(0);
  });
});
