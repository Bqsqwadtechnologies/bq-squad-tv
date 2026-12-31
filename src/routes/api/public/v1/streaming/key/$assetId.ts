import { createFileRoute } from "@tanstack/react-router";
import { isPlaybackChannel } from "@/lib/server/published-titles";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getUserProfile } from "@/lib/server/api";
import { assertContentAgeEligibility } from "@/lib/server/content-rating";
import { assertContentPlaybackRights } from "@/lib/server/content-rights";
import { verifyPlaybackToken } from "@/lib/server/storage/security";
import {
  decryptHlsContentKey,
  getStreamingSourceKey,
  type EncryptedStreamingSource,
} from "@/lib/server/streaming/source-encryption";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { MISSED_HEARTBEATS_SECONDS } from "@/routes/api/public/v1/sessions/-shared";
import { sessionPayerUid } from "@/lib/server/watch-party";

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export const Route = createFileRoute("/api/public/v1/streaming/key/$assetId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const assetId = params.assetId;
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId))
            throw new ApiError(400, "STREAM_KEY_INVALID", "The content key request is invalid.");
          const url = new URL(request.url);
          const sid = url.searchParams.get("sid") ?? "";
          const token = url.searchParams.get("token") ?? "";
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(sid))
            throw new ApiError(401, "STREAM_SESSION_INVALID", "The playback session is invalid.");
          const fs = await Firestore.create();
          const session = await fs.getDoc("sessions/" + sid);
          if (
            !session ||
            session["active"] !== true ||
            typeof session["uid"] !== "string" ||
            session["contentAssetId"] !== assetId ||
            session["deliveryMode"] !== "bq_hosted"
          ) {
            throw new ApiError(
              403,
              "STREAM_SESSION_REVOKED",
              "This playback session is no longer active.",
            );
          }
          const uid = session["uid"] as string;
          const now = Date.now();
          await verifyPlaybackToken(token, { sid, uid, path: "stream-key/" + assetId });
          await enforceRateLimit(fs, "stream-key:" + sid, { limit: 6, windowMs: 60_000 }, now);
          await fs.transact(["sessions/" + sid], (docs) => {
            const current = docs[0];
            if (
              !current ||
              current["active"] !== true ||
              current["uid"] !== uid ||
              current["contentAssetId"] !== assetId
            ) {
              throw new ApiError(
                403,
                "STREAM_SESSION_REVOKED",
                "This playback session is no longer active.",
              );
            }
            const startedAt =
              typeof current["keyFetchWindowStartedAt"] === "number"
                ? current["keyFetchWindowStartedAt"]
                : now;
            const count =
              typeof current["keyFetchCount"] === "number" ? current["keyFetchCount"] : 0;
            const activeWindow = now - startedAt < 600_000 && now >= startedAt;
            const nextStartedAt = activeWindow ? startedAt : now;
            const nextCount = (activeWindow ? count : 0) + 1;
            if (nextCount > 10)
              throw new ApiError(
                429,
                "STREAM_KEY_FETCH_LIMIT",
                "The protected key request limit has been reached for this session.",
              );
            return {
              result: undefined,
              writes: [
                {
                  update: {
                    name: fs.docName("sessions/" + sid),
                    fields: {
                      keyFetchWindowStartedAt: { integerValue: String(nextStartedAt) },
                      keyFetchCount: { integerValue: String(nextCount) },
                    },
                  },
                  updateMask: { fieldPaths: ["keyFetchWindowStartedAt", "keyFetchCount"] },
                },
              ],
            };
          });

          const lastHeartbeat =
            typeof session["lastHeartbeatAt"] === "string"
              ? Date.parse(session["lastHeartbeatAt"])
              : 0;
          if (
            !Number.isFinite(lastHeartbeat) ||
            // Same allowance as the heartbeat endpoint (see the HLS proxy).
            now - lastHeartbeat > MISSED_HEARTBEATS_SECONDS * 1000 ||
            lastHeartbeat > now + 60_000
          ) {
            await fs.patchDoc("sessions/" + sid, {
              active: false,
              status: "ended",
              endedAt: new Date(now).toISOString(),
              endReason: "HEARTBEAT_TIMEOUT",
            });
            throw new ApiError(
              403,
              "STREAM_SESSION_EXPIRED",
              "Playback authorization has expired.",
            );
          }
          // A watch-party sponsor's wallet pays for this stream, not the viewer's own.
          const wallet = await fs.getDoc("wallets/" + sessionPayerUid(session, uid));
          const balance =
            typeof wallet?.["balanceMinor"] === "number" &&
            Number.isSafeInteger(wallet["balanceMinor"])
              ? (wallet["balanceMinor"] as number)
              : 0;
          const today = new Date(now).toISOString().slice(0, 10);
          const spent =
            wallet?.["spentDate"] === today && typeof wallet["spentTodayMinor"] === "number"
              ? (wallet["spentTodayMinor"] as number)
              : 0;
          const dailyLimit =
            typeof wallet?.["dailySpendLimitMinor"] === "number"
              ? (wallet["dailySpendLimitMinor"] as number)
              : null;
          // Free titles keep playing with an empty wallet; only paid sessions are cut off.
          if (
            session["paidPlayback"] !== false &&
            (balance <= 0 || (dailyLimit !== null && spent >= dailyLimit))
          ) {
            await fs.patchDoc("sessions/" + sid, {
              active: false,
              status: "ended",
              endedAt: new Date(now).toISOString(),
              endReason: "WALLET_LIMIT",
            });
            throw new ApiError(
              403,
              "STREAM_WALLET_EXHAUSTED",
              "The wallet or daily viewing limit no longer allows playback.",
            );
          }
          const licenseUntil =
            typeof session["licenseValidUntil"] === "string"
              ? Date.parse(session["licenseValidUntil"])
              : Number.NaN;
          if (!Number.isFinite(licenseUntil) || now >= licenseUntil) {
            await fs.patchDoc("sessions/" + sid, {
              active: false,
              status: "ended",
              endedAt: new Date(now).toISOString(),
              endReason: "LICENSE_EXPIRED",
            });
            throw new ApiError(
              403,
              "STREAM_LICENSE_EXPIRED",
              "The content license is no longer active.",
            );
          }
          const channelId = typeof session["channelId"] === "string" ? session["channelId"] : "";
          const [channel, asset, profile] = await Promise.all([
            fs.getDoc("channels/" + channelId),
            fs.getDoc("contentAssets/" + assetId),
            getUserProfile(fs, uid),
          ]);
          if (
            !channel ||
            (!isPlaybackChannel(channel) && session["privatePreview"] !== true) ||
            !asset ||
            asset["channelId"] !== channelId ||
            asset["status"] !== "ready" ||
            asset["hlsEncryptionEnabled"] !== true ||
            !asset["encryptedHlsKey"]
          ) {
            throw new ApiError(
              403,
              "STREAM_KEY_UNAVAILABLE",
              "The protected content key is not available.",
            );
          }
          assertContentAgeEligibility(
            profile.adultEligible,
            channel["adultOnly"] === true || asset["adultOnly"] === true,
            asset["contentRating"] ?? channel["contentRating"],
          );
          assertContentPlaybackRights({
            contentStatus: asset["contentStatus"] ?? channel["contentStatus"] ?? "published",
            license: (asset["license"] ?? channel["license"] ?? null) as Record<
              string,
              unknown
            > | null,
            viewerCountry:
              typeof session["viewerCountry"] === "string" ? session["viewerCountry"] : "",
            platform: session["clientPlatform"] as "android" | "web" | "android_tv",
            paidPlayback: session["paidPlayback"] !== false,
          });
          const envelope = asset["encryptedHlsKey"] as EncryptedStreamingSource;
          const wrappingKey = getStreamingSourceKey(envelope.keyVersion);
          const encodedKey = await decryptHlsContentKey(
            envelope,
            assetId,
            wrappingKey.keyBase64Url,
          );
          const keyBytes = decodeBase64Url(encodedKey);
          if (keyBytes.length !== 16)
            throw new ApiError(500, "STREAM_KEY_INVALID", "The protected content key is invalid.");
          const keyBody = new ArrayBuffer(keyBytes.byteLength);
          new Uint8Array(keyBody).set(keyBytes);
          return new Response(keyBody, {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "content-length": "16",
              "cache-control": "no-store, private, max-age=0",
              pragma: "no-cache",
              "x-content-type-options": "nosniff",
              "referrer-policy": "no-referrer",
            },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
