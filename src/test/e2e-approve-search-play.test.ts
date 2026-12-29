// End to end: a producer's submitted video is approved under a category, then a viewer finds it
// in search, on the producer's page and the Movies shelf, opens it, and starts playback.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/access")>()),
  requireVerifiedViewer: vi.fn(),
}));
vi.mock("@/lib/server/legal-acceptance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/legal-acceptance")>()),
  assertLegalAcceptance: vi.fn(async () => undefined),
}));
vi.mock("@/lib/server/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/rate-limit")>()),
  enforceRateLimit: vi.fn(async () => undefined),
}));
vi.mock("@/lib/server/risk-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/risk-engine")>()),
  assertRiskStepUp: vi.fn(async () => undefined),
  recordRiskSignal: vi.fn(async () => undefined),
}));
vi.mock("@/lib/server/storage/expected-egress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/storage/expected-egress")>()),
  reserveExpectedStorageEgress: vi.fn(async () => ({ reservedBytes: 1_000_000 })),
  releaseExpectedStorageEgress: vi.fn(async () => undefined),
}));
vi.mock("@/lib/server/storage/security", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/storage/security")>()),
  signPlaybackToken: vi.fn(async () => "playback-token"),
}));
vi.mock("@/lib/server/session-lease-token", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/session-lease-token")>()),
  signSessionLeaseToken: vi.fn(async () => "lease-token"),
}));
vi.mock("@/lib/server/play-integrity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/play-integrity")>()),
  verifyPlayIntegrityToken: vi.fn(async () => undefined),
}));
vi.mock("@/lib/server/integrity-challenge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/integrity-challenge")>()),
  consumeIntegrityChallenge: vi.fn(async () => undefined),
}));
vi.mock("@/lib/server/storage/transfers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/storage/transfers")>();
  const { LEGACY_STREAM_DESTINATION_ID } = await import("@/lib/server/storage/asset-binding");
  return {
    ...actual,
    loadStreamStorageConfiguration: vi.fn(async () => ({
      configurationStatus: "configured",
      metadata: {
        destinationId: LEGACY_STREAM_DESTINATION_ID,
        enabled: true,
        mode: "active",
        paidEgressEnabled: false,
        healthStatus: "healthy",
      },
    })),
  };
});

import * as apiModule from "@/lib/server/api";
import * as accessModule from "@/lib/server/access";
import { Firestore } from "@/lib/server/firebase-admin";
import { createRoleIsolationStore } from "@/test/role-isolation-harness";
import { Route as ApprovalsRoute } from "@/routes/api/public/v1/zillionaire/approvals";
import { Route as SearchRoute } from "@/routes/api/public/v1/catalog/search";
import { Route as HomeRoute } from "@/routes/api/public/v1/catalog/home";
import { Route as AssetRoute } from "@/routes/api/public/v1/content-assets/$assetId";
import { Route as ProducerPageRoute } from "@/routes/api/public/v1/producers/$slug";
import { Route as SessionStartRoute } from "@/routes/api/public/v1/sessions/start";

type Handler = (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
function handler(route: unknown, method: "GET" | "POST"): Handler {
  return (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server
    .handlers[method]!;
}

const OWNER = {
  uid: "owner-uid",
  email: "owner@bqsqwad.tv",
  emailVerified: true,
  authTime: Math.floor(Date.now() / 1000),
  issuedAt: Math.floor(Date.now() / 1000),
  customClaims: {},
};
const VIEWER = { ...OWNER, uid: "viewer-uid", email: "viewer@example.com" };
const PRODUCER_UID = "producer-uid";
const ASSET_ID = "asset_e2e_movie";

function seed(store: Map<string, Record<string, unknown>>) {
  const now = new Date().toISOString();
  store.set(`producers/${PRODUCER_UID}`, {
    uid: PRODUCER_UID,
    displayName: "Lagos Films",
    slug: "lagos-films",
    verificationStatus: "APPROVED",
  });
  store.set(`users/${VIEWER.uid}`, {
    uid: VIEWER.uid,
    status: "active",
    dateOfBirth: "1990-01-01",
    adultEligible: true,
  });
  store.set(`wallets/${VIEWER.uid}`, {
    uid: VIEWER.uid,
    balanceMinor: 0,
    heldBalanceMinor: 0,
    currency: "NGN",
    updatedAt: now,
  });
  // A producer submission that has finished processing and waits for review.
  store.set(`contentAssets/${ASSET_ID}`, {
    assetId: ASSET_ID,
    title: "Midnight In Ikeja",
    description: "A Lagos night thriller.",
    ownerUid: PRODUCER_UID,
    producerUid: PRODUCER_UID,
    contentType: "movie",
    genre: "Thriller",
    status: "processed_pending_review",
    approvalStatus: "pending",
    contentStatus: "pending_review",
    published: false,
    ownershipDeclaration: true,
    copyrightDeclaration: true,
    storagePath: `hls/${ASSET_ID}/master.m3u8`,
    hlsManifestKey: `hls/${ASSET_ID}/master.m3u8`,
    transcodeJobStatus: "completed",
    durationSeconds: 5400,
    license: { status: "pending", territoryCodes: ["NG"], platforms: ["web"] },
    submittedFrom: { producerName: "Lagos Films" },
    agreement: {
      agreementId: "agr_" + "e".repeat(32),
      type: "master",
      version: "2026-12-29-draft-1",
      signedAt: now,
      signedName: "Lagos Films",
      masterAgreementId: "agr_" + "e".repeat(32),
      attachedAt: now,
    },
    createdAt: now,
  });
}

describe("E2E: approve a categorized video, find it in search, play it", () => {
  beforeEach(() => {
    process.env["ZILLIONAIRE_EMAIL"] = OWNER.email;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("approval requires a category, then the title is searchable, listed and playable", async () => {
    const { store, fs } = createRoleIsolationStore();
    seed(store);
    vi.spyOn(Firestore, "create").mockResolvedValue(fs);
    const requireUser = vi.spyOn(apiModule, "requireUser");

    // 1. Approving without a category is refused.
    requireUser.mockResolvedValue(OWNER);
    const approve = handler(ApprovalsRoute, "POST");
    const approveRequest = (body: Record<string, unknown>) =>
      new Request("https://bqsqwad.tv/api/public/v1/zillionaire/approvals", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer owner" },
        body: JSON.stringify(body),
      });
    const missing = await approve({
      request: approveRequest({ action: "approve", itemIds: [`video:${ASSET_ID}`], notes: "" }),
      params: {},
    });
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toMatch(/category/i);
    expect(store.get(`contentAssets/${ASSET_ID}`)?.["published"]).toBe(false);

    // 2. Approving under "Movies" puts it live on the producer's title channel.
    const approved = await approve({
      request: approveRequest({
        action: "approve",
        itemIds: [`video:${ASSET_ID}`],
        notes: "",
        category: "Movies",
      }),
      params: {},
    });
    expect(approved.status, JSON.stringify(await approved.clone().json())).toBe(200);
    const asset = store.get(`contentAssets/${ASSET_ID}`)!;
    expect(asset).toMatchObject({
      status: "ready",
      contentStatus: "published",
      published: true,
      approvalStatus: "approved",
      category: "Movies",
      channelId: `vod_${PRODUCER_UID}`,
    });
    expect(store.get(`channels/vod_${PRODUCER_UID}`)?.["published"]).toBe(true);

    // 3. A signed-out visitor finds it in search by title and by category.
    const search = handler(SearchRoute, "GET");
    const byTitle = await (
      await search({
        request: new Request("https://bqsqwad.tv/api/public/v1/catalog/search?q=ikeja"),
        params: {},
      })
    ).json();
    expect(byTitle.titles.map((t: { id: string }) => t.id)).toContain(ASSET_ID);
    const byCategory = await (
      await search({
        request: new Request("https://bqsqwad.tv/api/public/v1/catalog/search?q=movies"),
        params: {},
      })
    ).json();
    expect(byCategory.titles.map((t: { id: string }) => t.id)).toContain(ASSET_ID);

    // 4. It is on the home catalogue (Movies shelf) and on the producer's own page.
    const home = await (
      await handler(
        HomeRoute,
        "GET",
      )({ request: new Request("https://bqsqwad.tv/api/public/v1/catalog/home"), params: {} })
    ).json();
    expect(JSON.stringify(home)).toContain(ASSET_ID);
    const page = await (
      await handler(
        ProducerPageRoute,
        "GET",
      )({
        request: new Request("https://bqsqwad.tv/api/public/v1/producers/lagos-films"),
        params: { slug: "lagos-films" },
      })
    ).json();
    expect(page.titles.map((t: { id: string }) => t.id)).toContain(ASSET_ID);

    // 5. A viewer opens the title page and starts playback.
    requireUser.mockResolvedValue(VIEWER);
    vi.mocked(accessModule.requireVerifiedViewer).mockResolvedValue({ user: VIEWER } as never);
    const detail = await handler(
      AssetRoute,
      "GET",
    )({
      request: new Request(
        `https://bqsqwad.tv/api/public/v1/content-assets/${ASSET_ID}?channelId=vod_${PRODUCER_UID}`,
        { headers: { authorization: "Bearer viewer" } },
      ),
      params: { assetId: ASSET_ID },
    });
    expect(detail.status, JSON.stringify(await detail.clone().json())).toBe(200);
    const detailBody = await detail.json();
    expect(detailBody.content.producer?.slug).toBe("lagos-films");

    const start = await handler(
      SessionStartRoute,
      "POST",
    )({
      request: new Request("https://bqsqwad.tv/api/public/v1/sessions/start", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer viewer",
          "cf-ipcountry": "NG",
        },
        body: JSON.stringify({
          channelId: `vod_${PRODUCER_UID}`,
          contentAssetId: ASSET_ID,
          clientPlatform: "android_tv",
          integrityNonce: crypto.randomUUID(),
          integrityToken: "test",
          idempotencyKey: crypto.randomUUID(),
        }),
      }),
      params: {},
    });
    expect(start.status, JSON.stringify(await start.clone().json())).toBe(201);
    const session = await start.json();
    expect(session.playbackUrl).toBeTruthy();
    expect(session.ratePerMinuteMinor).toBe(0);
  });

  it("titles uploaded from the Zillionaire console appear on the verified BQ SQWAD TV page", async () => {
    const { store, fs } = createRoleIsolationStore();
    vi.spyOn(Firestore, "create").mockResolvedValue(fs);
    store.set("channels/bq_sqwad_library", {
      ownerUid: "platform",
      isSystemLibrary: true,
      published: false,
      status: "ACTIVE",
    });
    store.set("contentAssets/platform_movie", {
      title: "BQ Original",
      ownerUid: OWNER.uid,
      channelId: "bq_sqwad_library",
      status: "ready",
      contentStatus: "published",
      published: true,
      category: "Movies",
    });
    const res = await handler(
      ProducerPageRoute,
      "GET",
    )({
      request: new Request("https://bqsqwad.tv/api/public/v1/producers/bq-sqwad-tv"),
      params: { slug: "bq-sqwad-tv" },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.producer).toMatchObject({
      name: "BQ SQWAD TV",
      verified: true,
      blueVerified: true,
    });
    expect(body.titles.map((t: { id: string }) => t.id)).toEqual(["platform_movie"]);
    expect(store.get("producers/platform")?.["isPlatformPage"]).toBe(true);
  });
});
