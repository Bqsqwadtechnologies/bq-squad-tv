import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/access")>()),
  requireVerifiedViewer: vi.fn(),
}));
vi.mock("@/lib/server/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/rate-limit")>()),
  enforceRateLimit: vi.fn(async () => ({ remaining: 10, resetAt: Date.now() + 60_000 })),
}));

import { Route as ManageRoute } from "@/routes/api/public/v1/zillionaire/live-channels/index";
import { Route as ChannelRoute } from "@/routes/api/public/v1/channels/$channelId";
import { Firestore } from "@/lib/server/firebase-admin";
import * as apiModule from "@/lib/server/api";
import * as accessModule from "@/lib/server/access";
import * as rolesModule from "@/lib/server/roles";
import * as auditModule from "@/lib/server/audit";
import { setCloudflareFetchForTests } from "@/lib/server/cloudflare-stream";

const INPUT_ID = "f256e6ea9341d51eea64c9454659e576";
const SECOND_INPUT_ID = "0123456789abcdef0123456789abcdef";
const ACCOUNT = "a".repeat(32);

type Doc = Record<string, unknown>;

function memoryFirestore() {
  const docs: Record<string, Doc> = {};
  const fs = {
    getDoc: vi.fn(async (path: string) => (docs[path] ? { ...docs[path] } : null)),
    setDoc: vi.fn(async (path: string, fields: Doc) => {
      docs[path] = { ...fields };
    }),
    patchDoc: vi.fn(async (path: string, fields: Doc) => {
      docs[path] = { ...(docs[path] ?? {}), ...fields };
    }),
    deleteDoc: vi.fn(async (path: string) => {
      delete docs[path];
    }),
    query: vi.fn(async (collection: string) =>
      Object.entries(docs)
        .filter(([key]) => key.startsWith(collection + "/") && key.split("/").length === 2)
        .map(([key, value]) => ({ __id: key.split("/")[1], ...value })),
    ),
  };
  return { fs, docs };
}

let privateJwkBase64 = "";
async function makeSigningKey() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  privateJwkBase64 = btoa(JSON.stringify(jwk));
  return pair.publicKey;
}

function cloudflareMock(state: { connected: boolean; inputs: string[]; calls: string[] }) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    state.calls.push(
      `${method} ${url.replace(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`, "")}`,
    );
    const ok = (result: unknown) =>
      new Response(JSON.stringify({ success: true, result }), { status: 200 });
    if (url.endsWith("/stream/live_inputs") && method === "POST") {
      const uid = state.inputs.shift() ?? INPUT_ID;
      return ok({
        uid,
        rtmps: { url: "rtmps://live.cloudflare.com:443/live/", streamKey: "secret-key-" + uid },
        srt: { url: "srt://live.cloudflare.com:778", streamId: "sid", passphrase: "pass" },
      });
    }
    if (url.includes("/stream/live_inputs/") && method === "GET") {
      return ok({
        uid: INPUT_ID,
        status: { current: { state: state.connected ? "connected" : "disconnected" } },
      });
    }
    if (url.includes("/stream/live_inputs/") && (method === "PUT" || method === "DELETE"))
      return ok({});
    if (url.endsWith("/stream/keys") && method === "POST")
      return ok({ id: "key-1", jwk: privateJwkBase64 });
    return new Response(JSON.stringify({ success: false }), { status: 404 });
  });
}

function post(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const manage = (body: unknown) =>
  (ManageRoute.options.server!.handlers as any).POST({
    request: post("https://bqsqwad.tv/api/public/v1/zillionaire/live-channels/", body),
  }) as Promise<Response>;
const watch = (channelId: string) =>
  (ChannelRoute.options.server!.handlers as any).POST({
    request: post(`https://bqsqwad.tv/api/public/v1/channels/${channelId}`, {}),
    params: { channelId },
  }) as Promise<Response>;
const details = (channelId: string) =>
  (ChannelRoute.options.server!.handlers as any).GET({
    request: new Request(`https://bqsqwad.tv/api/public/v1/channels/${channelId}`),
    params: { channelId },
  }) as Promise<Response>;

describe("Cloudflare live broadcasting: ingest to playback", () => {
  let memory: ReturnType<typeof memoryFirestore>;
  let cf: { connected: boolean; inputs: string[]; calls: string[] };
  let publicKey: CryptoKey;

  beforeEach(async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", ACCOUNT);
    vi.stubEnv("CLOUDFLARE_STREAM_API_TOKEN", "test-token");
    vi.stubEnv("CLOUDFLARE_STREAM_CUSTOMER_CODE", "abc123xyz");
    publicKey = await makeSigningKey();
    memory = memoryFirestore();
    cf = { connected: false, inputs: [INPUT_ID, SECOND_INPUT_ID], calls: [] };
    setCloudflareFetchForTests(cloudflareMock(cf));
    vi.spyOn(Firestore, "create").mockResolvedValue(memory.fs as never);
    vi.spyOn(apiModule, "requireUser").mockResolvedValue({
      uid: "owner-1",
      email: "o@bq.tv",
    } as never);
    vi.spyOn(rolesModule, "requireZillionaireModule").mockResolvedValue(true as never);
    vi.spyOn(auditModule, "writeAuditLog").mockResolvedValue(undefined as never);
    vi.mocked(accessModule.requireVerifiedViewer).mockResolvedValue({
      user: { uid: "viewer-1", email: "v@bq.tv", emailVerified: true },
      fs: memory.fs,
    } as never);
    memory.docs["users/viewer-1"] = { status: "ACTIVE", dateOfBirth: "1990-01-01" };
  });

  afterEach(() => {
    setCloudflareFetchForTests(null);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function createChannel() {
    const response = await manage({
      action: "CREATE_LIVE_CHANNEL",
      name: "BQ Live",
      reason: "launch live channel",
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { channelId: string; ingest: Doc; channel: Doc };
  }

  it("creates a private ingest point and never stores the stream key on the public channel", async () => {
    const { channelId, ingest, channel } = await createChannel();
    expect(ingest["rtmpsUrl"]).toBe("rtmps://live.cloudflare.com:443/live/");
    expect(ingest["streamKey"]).toBe("secret-key-" + INPUT_ID);
    expect(channel["liveSource"]).toBe("cloudflare");
    expect(JSON.stringify(memory.docs[`channels/${channelId}`])).not.toContain("secret-key");
    expect(memory.docs[`liveIngestCredentials/${channelId}`]?.["streamKey"]).toBe(
      "secret-key-" + INPUT_ID,
    );

    const publicDetails = await details(channelId);
    expect(JSON.stringify(await publicDetails.json())).not.toContain("secret-key");
  });

  it("refuses playback while the encoder is offline, then serves a signed HLS URL once it connects", async () => {
    const { channelId } = await createChannel();
    memory.docs[`channels/${channelId}`] = {
      ...memory.docs[`channels/${channelId}`],
      published: true,
    };

    const offline = await watch(channelId);
    expect(offline.status).toBe(409);
    expect((await offline.json()).code).toBe("CHANNEL_OFFLINE");

    cf.connected = true;
    const live = await watch(channelId);
    expect(live.status).toBe(200);
    const body = (await live.json()) as { playbackUrl: string; expiresAt: string };
    const match = body.playbackUrl.match(
      /^https:\/\/customer-abc123xyz\.cloudflarestream\.com\/([^/]+)\/manifest\/video\.m3u8$/,
    );
    expect(match).not.toBeNull();
    const [header, payload, signature] = match![1]!.split(".");
    const claims = JSON.parse(atob(payload!.replace(/-/g, "+").replace(/_/g, "/")));
    expect(claims.sub).toBe(INPUT_ID);
    expect(claims.kid).toBe("key-1");
    expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
    const sigBytes = Uint8Array.from(atob(signature!.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
      c.charCodeAt(0),
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      sigBytes,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    expect(valid).toBe(true);
    expect(memory.docs[`channels/${channelId}`]?.["isLive"]).toBe(true);
    expect(memory.docs["platformSecrets/cloudflareStreamSigningKey"]?.["keyId"]).toBe("key-1");
  });

  it("does not play unpublished, suspended or paid channels", async () => {
    const { channelId } = await createChannel();
    cf.connected = true;
    memory.docs[`channels/${channelId}`] = {
      ...memory.docs[`channels/${channelId}`],
      published: false,
    };
    expect((await watch(channelId)).status).toBe(404);
    memory.docs[`channels/${channelId}`] = {
      ...memory.docs[`channels/${channelId}`],
      published: true,
      status: "SUSPENDED",
    };
    expect((await watch(channelId)).status).toBe(404);
    memory.docs[`channels/${channelId}`] = {
      ...memory.docs[`channels/${channelId}`],
      status: "ACTIVE",
      paid: true,
      ratePerMinuteMinor: 50,
    };
    expect((await watch(channelId)).status).toBe(402);
  });

  it("rotates the stream key and force stop disables the input", async () => {
    const { channelId } = await createChannel();
    const rotated = await manage({
      action: "ROTATE_INGEST",
      channelId,
      confirmation: true,
      reason: "key leaked",
    });
    expect(rotated.status).toBe(200);
    expect((await rotated.json()).ingest.streamKey).toBe("secret-key-" + SECOND_INPUT_ID);
    expect(memory.docs[`channels/${channelId}`]?.["cloudflareLiveInputId"]).toBe(SECOND_INPUT_ID);
    expect(cf.calls).toContain(`DELETE /stream/live_inputs/${INPUT_ID}`);

    memory.docs[`channels/${channelId}`] = {
      ...memory.docs[`channels/${channelId}`],
      isLive: true,
      streamStatus: "LIVE",
    };
    const stop = await manage({ action: "FORCE_STOP", channelId, reason: "policy breach" });
    expect(stop.status).toBe(200);
    expect(cf.calls).toContain(`PUT /stream/live_inputs/${SECOND_INPUT_ID}`);
  });

  it("explains when Cloudflare secrets are missing", async () => {
    vi.stubEnv("CLOUDFLARE_STREAM_API_TOKEN", "");
    const response = await manage({
      action: "CREATE_LIVE_CHANNEL",
      name: "BQ Live",
      reason: "launch live channel",
    });
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.code).toBe("LIVE_STREAMING_NOT_CONFIGURED");
    expect(body.message).toContain("Live streaming is not set up yet");
  });

  it("plays a pasted provider link straight away, including links without .m3u8", async () => {
    const created = await manage({
      action: "CREATE_LIVE_CHANNEL",
      name: "Partner TV",
      source: "external_hls",
      streamUrl: "  https://cdn.partner.example/live/channel1?token=abc  ",
      failoverStreamUrl: "https://backup.partner.example/live/index.m3u8",
      reason: "partner feed",
    });
    expect(created.status).toBe(201);
    const { channelId } = (await created.json()) as { channelId: string };
    const doc = memory.docs[`channels/${channelId}`]!;
    expect(doc["isLive"]).toBe(true);
    expect(doc["streamStatus"]).toBe("LIVE");
    expect(doc["streamUrl"]).toBe("https://cdn.partner.example/live/channel1?token=abc");
    expect(cf.calls).toHaveLength(0);

    const live = await watch(channelId);
    expect(live.status).toBe(200);
    const body = await live.json();
    expect(body.playbackUrl).toBe("https://cdn.partner.example/live/channel1?token=abc");
    expect(body.protocol).toBe("hls");
    expect(body.failoverUrl).toBe("https://backup.partner.example/live/index.m3u8");
  });

  it("explains bad provider links in plain words", async () => {
    const response = await manage({
      action: "CREATE_LIVE_CHANNEL",
      name: "Partner TV",
      source: "external_hls",
      streamUrl: "http://insecure.example/live.m3u8",
      reason: "partner feed",
    });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.issues[0]).toContain("https://");
  });

  it("changes the provider link from the dashboard and keeps the channel live", async () => {
    const created = await manage({
      action: "CREATE_LIVE_CHANNEL",
      name: "Partner TV",
      source: "external_hls",
      streamUrl: "https://cdn.partner.example/old.m3u8",
      reason: "partner feed",
    });
    const { channelId } = (await created.json()) as { channelId: string };
    const update = await manage({
      action: "UPDATE_STREAM_SOURCE",
      channelId,
      source: "external_hls",
      streamUrl: "https://cdn.partner.example/new.m3u8",
      reason: "provider changed link",
    });
    expect(update.status).toBe(200);
    expect(memory.docs[`channels/${channelId}`]?.["streamUrl"]).toBe(
      "https://cdn.partner.example/new.m3u8",
    );
    const body = await (await watch(channelId)).json();
    expect(body.playbackUrl).toBe("https://cdn.partner.example/new.m3u8");
  });

  it("switches between OBS broadcasting and a provider link", async () => {
    const { channelId } = await createChannel();
    const toProvider = await manage({
      action: "UPDATE_STREAM_SOURCE",
      channelId,
      source: "external_hls",
      streamUrl: "https://cdn.partner.example/live.m3u8",
      reason: "use partner feed",
    });
    expect(toProvider.status).toBe(200);
    expect(cf.calls).toContain(`PUT /stream/live_inputs/${INPUT_ID}`);
    expect(memory.docs[`channels/${channelId}`]?.["liveSource"]).toBe("external_hls");
    expect((await (await watch(channelId)).json()).playbackUrl).toBe(
      "https://cdn.partner.example/live.m3u8",
    );

    const toObs = await manage({
      action: "UPDATE_STREAM_SOURCE",
      channelId,
      source: "cloudflare",
      reason: "back to studio",
    });
    expect(toObs.status).toBe(200);
    const obs = await toObs.json();
    expect(obs.ingest.streamKey).toBe("secret-key-" + SECOND_INPUT_ID);
    expect(memory.docs[`channels/${channelId}`]?.["cloudflareLiveInputId"]).toBe(SECOND_INPUT_ID);
    expect(memory.docs[`channels/${channelId}`]?.["isLive"]).toBe(false);
  });
});
