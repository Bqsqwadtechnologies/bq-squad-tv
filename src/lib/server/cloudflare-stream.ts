import { ApiError, type Firestore } from "@/lib/server/firebase-admin";

/**
 * Cloudflare Stream Live adapter.
 *
 * Broadcasters push RTMPS/SRT to Cloudflare; viewers receive a short-lived signed
 * HLS URL. The app never proxies video. Required secrets (set in Lovable Secrets):
 *   CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_STREAM_API_TOKEN (Stream:Edit),
 *   CLOUDFLARE_STREAM_CUSTOMER_CODE (the "xxxx" in customer-xxxx.cloudflarestream.com).
 * The signing key used for viewer tokens is created on first use through the API and
 * kept in the server-only `platformSecrets` collection (clients are denied by rules).
 */

const API_BASE = "https://api.cloudflare.com/client/v4";
const SIGNING_KEY_PATH = "platformSecrets/cloudflareStreamSigningKey";
export const LIVE_STATUS_TTL_MS = 30_000;

type Doc = Record<string, unknown>;

export interface CloudflareStreamConfig {
  accountId: string;
  apiToken: string;
  customerCode: string;
}

export interface LiveIngestCredentials {
  liveInputId: string;
  rtmpsUrl: string;
  streamKey: string;
  srtUrl: string | null;
  srtStreamId: string | null;
  srtPassphrase: string | null;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (input, init) => fetch(input, init);

/** Test seam: replace the network layer. */
export function setCloudflareFetchForTests(next: FetchLike | null): void {
  fetchImpl = next ?? ((input, init) => fetch(input, init));
}

export function isCloudflareStreamConfigured(): boolean {
  return Boolean(
    process.env["CLOUDFLARE_ACCOUNT_ID"]?.trim() &&
    process.env["CLOUDFLARE_STREAM_API_TOKEN"]?.trim() &&
    process.env["CLOUDFLARE_STREAM_CUSTOMER_CODE"]?.trim(),
  );
}

export function getCloudflareStreamConfig(): CloudflareStreamConfig {
  const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"]?.trim() ?? "";
  const apiToken = process.env["CLOUDFLARE_STREAM_API_TOKEN"]?.trim() ?? "";
  const customerCode = (process.env["CLOUDFLARE_STREAM_CUSTOMER_CODE"]?.trim() ?? "")
    .replace(/^customer-/, "")
    .replace(/\.cloudflarestream\.com.*$/, "");
  if (!accountId || !apiToken || !customerCode) {
    throw new ApiError(
      503,
      "LIVE_STREAMING_NOT_CONFIGURED",
      "Live streaming is not set up yet. An owner needs to add the live video account ID, API key and customer code.",
    );
  }
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-z0-9]{6,64}$/i.test(customerCode)) {
    throw new ApiError(
      503,
      "LIVE_STREAMING_MISCONFIGURED",
      "The live video account ID or customer code is not in the expected format.",
    );
  }
  return { accountId, apiToken, customerCode };
}

async function cloudflare<T = Doc>(path: string, init: RequestInit = {}): Promise<T> {
  const { accountId, apiToken } = getCloudflareStreamConfig();
  const response = await fetchImpl(`${API_BASE}/accounts/${accountId}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${apiToken}`,
      "content-type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: init.signal ?? AbortSignal.timeout(8_000),
  });
  let payload: { success?: boolean; result?: T; errors?: Array<{ message?: string }> } = {};
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    payload = {};
  }
  if (!response.ok || payload.success === false) {
    if (response.status === 404) {
      throw new ApiError(
        404,
        "LIVE_INPUT_NOT_FOUND",
        "This live ingest point no longer exists. Create a new stream key.",
      );
    }
    const detail = payload.errors
      ?.map((e) => e.message)
      .filter(Boolean)
      .join("; ");
    console.error("[live] Cloudflare Stream API error", response.status, detail?.slice(0, 300));
    throw new ApiError(
      502,
      "LIVE_PROVIDER_ERROR",
      "The live video service could not complete this request. Try again in a moment.",
    );
  }
  return payload.result as T;
}

function credentialsFrom(result: Doc): LiveIngestCredentials {
  const rtmps = (result["rtmps"] ?? {}) as Doc;
  const srt = (result["srt"] ?? {}) as Doc;
  const uid = typeof result["uid"] === "string" ? result["uid"] : "";
  const rtmpsUrl = typeof rtmps["url"] === "string" ? rtmps["url"] : "";
  const streamKey = typeof rtmps["streamKey"] === "string" ? rtmps["streamKey"] : "";
  if (!/^[a-f0-9]{32}$/i.test(uid) || !rtmpsUrl.startsWith("rtmps://") || !streamKey) {
    throw new ApiError(
      502,
      "LIVE_PROVIDER_ERROR",
      "The live video service returned incomplete ingest details. Try again.",
    );
  }
  return {
    liveInputId: uid,
    rtmpsUrl,
    streamKey,
    srtUrl: typeof srt["url"] === "string" ? srt["url"] : null,
    srtStreamId: typeof srt["streamId"] === "string" ? srt["streamId"] : null,
    srtPassphrase: typeof srt["passphrase"] === "string" ? srt["passphrase"] : null,
  };
}

export async function createLiveInput(input: {
  channelId: string;
  name: string;
}): Promise<LiveIngestCredentials> {
  const result = await cloudflare<Doc>("/stream/live_inputs", {
    method: "POST",
    headers: { "Idempotency-Key": `bq-${input.channelId}-${Date.now()}` },
    body: JSON.stringify({
      meta: { name: input.name.slice(0, 100), channelId: input.channelId, app: "bq-sqwad-tv" },
      enabled: true,
      recording: { mode: "automatic", requireSignedURLs: true, timeoutSeconds: 10 },
    }),
  });
  return credentialsFrom(result);
}

export async function deleteLiveInput(liveInputId: string): Promise<void> {
  if (!/^[a-f0-9]{32}$/i.test(liveInputId)) return;
  try {
    await cloudflare(`/stream/live_inputs/${liveInputId}`, { method: "DELETE" });
  } catch (error) {
    if (error instanceof ApiError && error.code === "LIVE_INPUT_NOT_FOUND") return;
    throw error;
  }
}

/** Disable a live input so Cloudflare drops the current broadcast and refuses new ones. */
export async function disableLiveInput(liveInputId: string): Promise<void> {
  if (!/^[a-f0-9]{32}$/i.test(liveInputId)) return;
  await cloudflare(`/stream/live_inputs/${liveInputId}`, {
    method: "PUT",
    body: JSON.stringify({ enabled: false }),
  });
}

export type LiveInputState = "connected" | "disconnected" | "unknown";

export async function getLiveInputState(liveInputId: string): Promise<LiveInputState> {
  if (!/^[a-f0-9]{32}$/i.test(liveInputId)) return "unknown";
  const result = await cloudflare<Doc>(`/stream/live_inputs/${liveInputId}`, {
    method: "GET",
    signal: AbortSignal.timeout(3_000),
  });
  const status = (result["status"] ?? null) as Doc | null;
  const current = (status?.["current"] ?? null) as Doc | null;
  const state = typeof current?.["state"] === "string" ? current["state"] : "";
  if (state === "connected") return "connected";
  if (state) return "disconnected";
  return status === null ? "disconnected" : "unknown";
}

export function isCloudflareLiveChannel(channel: Doc | null | undefined): boolean {
  return (
    !!channel &&
    channel["liveSource"] === "cloudflare" &&
    typeof channel["cloudflareLiveInputId"] === "string"
  );
}

/**
 * Refresh the cached live flag for Cloudflare-backed channels whose last check is older
 * than LIVE_STATUS_TTL_MS. Failures leave the cached value untouched. Mutates in place.
 */
export async function refreshCloudflareLiveStatus(
  fs: Pick<Firestore, "patchDoc">,
  channels: Array<Doc & { __id?: string }>,
  now = Date.now(),
): Promise<void> {
  if (!isCloudflareStreamConfigured()) return;
  const stale = channels.filter((channel) => {
    if (!isCloudflareLiveChannel(channel)) return false;
    if (String(channel["status"] ?? "").toUpperCase() === "SUSPENDED") return false;
    const checked = Date.parse(String(channel["liveCheckedAt"] ?? ""));
    return !Number.isFinite(checked) || now - checked > LIVE_STATUS_TTL_MS;
  });
  await Promise.all(
    stale.slice(0, 25).map(async (channel) => {
      const id = String(channel.__id ?? channel["id"] ?? "");
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return;
      try {
        const state = await getLiveInputState(String(channel["cloudflareLiveInputId"]));
        if (state === "unknown") return;
        const isLive = state === "connected";
        const nowIso = new Date(now).toISOString();
        const update: Doc = {
          isLive,
          streamStatus: isLive ? "LIVE" : "OFFLINE",
          liveCheckedAt: nowIso,
          updatedAt: nowIso,
        };
        if (isLive && channel["isLive"] !== true) update["liveStartedAt"] = nowIso;
        if (!isLive && channel["isLive"] === true) update["liveEndedAt"] = nowIso;
        Object.assign(channel, update);
        await fs.patchDoc("channels/" + id, update);
      } catch {
        // Keep the last known state when Cloudflare cannot be reached.
      }
    }),
  );
}

function base64UrlEncode(bytes: Uint8Array | string): string {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let binary = "";
  for (const byte of raw) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function loadSigningKey(fs: Pick<Firestore, "getDoc" | "setDoc">): Promise<{
  keyId: string;
  jwk: JsonWebKey;
}> {
  const stored = await fs.getDoc(SIGNING_KEY_PATH);
  let keyId = typeof stored?.["keyId"] === "string" ? stored["keyId"] : "";
  let jwkBase64 = typeof stored?.["jwk"] === "string" ? stored["jwk"] : "";
  if (!keyId || !jwkBase64) {
    const created = await cloudflare<Doc>("/stream/keys", { method: "POST", body: "{}" });
    keyId = typeof created["id"] === "string" ? created["id"] : "";
    jwkBase64 = typeof created["jwk"] === "string" ? created["jwk"] : "";
    if (!keyId || !jwkBase64) {
      throw new ApiError(
        502,
        "LIVE_PROVIDER_ERROR",
        "The live video service could not prepare secure playback. Try again.",
      );
    }
    await fs.setDoc(SIGNING_KEY_PATH, {
      keyId,
      jwk: jwkBase64,
      createdAt: new Date().toISOString(),
    });
  }
  const jwk = JSON.parse(atob(jwkBase64)) as JsonWebKey;
  return { keyId, jwk };
}

/** Sign a short-lived Cloudflare Stream token for one live input or video. */
export async function signStreamToken(
  fs: Pick<Firestore, "getDoc" | "setDoc">,
  videoOrInputId: string,
  ttlSeconds = 2 * 60 * 60,
): Promise<{ token: string; expiresAt: string }> {
  const { keyId, jwk } = await loadSigningKey(fs);
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const exp = now + Math.max(60, Math.min(ttlSeconds, 12 * 60 * 60));
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", kid: keyId, typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({ sub: videoOrInputId, kid: keyId, exp, nbf: now - 30 }),
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return {
    token: `${header}.${payload}.${base64UrlEncode(new Uint8Array(signature))}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function signedHlsUrl(token: string): string {
  const { customerCode } = getCloudflareStreamConfig();
  return `https://customer-${customerCode}.cloudflarestream.com/${token}/manifest/video.m3u8`;
}
