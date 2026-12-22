import { availableMinor, dropPartyPayer, partyPayerFor } from "@/lib/server/watch-party";
import { verifyPreviewToken } from "@/lib/server/preview-grants";
import { viewerCountryFor } from "@/lib/server/residency";
import { isAvailableInRegion } from "@/lib/server/region-availability";
import { isPlaybackChannel } from "@/lib/server/published-titles";
import { isReleased } from "@/lib/title-schedule";
import { requireVerifiedViewer } from "@/lib/server/access";
import { isPlayableStorageDestination } from "@/lib/server/storage/registry";
import { createFileRoute } from "@tanstack/react-router";
import { recordUniqueView } from "@/lib/server/unique-views";
import {
  SIGN_IN_FOR_PAID_PLAYBACK,
  guestUidFor,
  hasBearerToken,
  withoutGuestWalletWrites,
} from "@/lib/server/guest-viewer";
import { z } from "zod";
import { ApiError, Firestore, encodeFields } from "@/lib/server/firebase-admin";
import { errorBody, getWallet, parseBody, requireUser, userProfileFromDoc } from "@/lib/server/api";
import {
  applyViewerCustomPrice,
  customPriceIsFree,
  readViewerCustomPricing,
} from "@/lib/server/viewer-custom-price";
import { assertContentAgeEligibility } from "@/lib/server/content-rating";
import { assertContentPlaybackRights, type PlaybackPlatform } from "@/lib/server/content-rights";
import { consumeIntegrityChallenge } from "@/lib/server/integrity-challenge";
import { verifyPlayIntegrityToken, isPlayIntegrityConfigured } from "@/lib/server/play-integrity";
import {
  clientRateMinor,
  getPricingConfig,
  requireMinorUnitAmount,
  requirePerMinuteRate,
} from "@/lib/server/pricing";
import { titleCountryRateMinor } from "@/lib/server/live-title-rate";
import { getPlatformSettings } from "@/lib/server/platform-settings";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { isSafeStoragePath, signPlaybackToken } from "@/lib/server/storage/security";
import { signSessionLeaseToken } from "@/lib/server/session-lease-token";
import { assertRiskStepUp, recordRiskSignal } from "@/lib/server/risk-engine";
import { acquireSessionLease } from "@/lib/server/session-limits";
import { initialSessionHold } from "@/lib/server/session-holds";
import {
  loadSourceStorageConfiguration,
  loadStreamStorageConfiguration,
} from "@/lib/server/storage/transfers";
import {
  isProgressiveLive,
  progressiveSourceKey,
  PROGRESSIVE_EXTENSION,
  withSourceBinding,
} from "@/lib/server/progressive-playback";
import {
  estimateExpectedPlaybackBytes,
  reserveExpectedStorageEgress,
  releaseExpectedStorageEgress,
} from "@/lib/server/storage/expected-egress";
import { resolveAssetStreamBinding } from "@/lib/server/storage/asset-binding";
import {
  assertWebRefreshSessionActive,
  readWebRefreshCookie,
  refreshFirebaseWebSession,
  rotateWebRefreshSession,
  requireSameOrigin,
  webRefreshCookie,
} from "@/lib/server/web-session";

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const bodySchema = z.object({
  channelId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  contentAssetId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .optional(),
  clientPlatform: z.enum(["android", "web", "android_tv"]),
  integrityNonce: z.string().uuid().optional(),
  integrityToken: z.string().min(1).max(20_000).optional(),
  idempotencyKey: z.string().uuid(),
  previewToken: z.string().optional(),
  /** Watching inside a watch party: pay from my own wallet even if someone offered to pay. */
  payOwn: z.boolean().optional(),
  /** Watching inside a watch party: someone in the room may be paying for this viewer. */
  watchPartyId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .optional(),
});

async function makePlaybackUrl(
  requestUrl: string,
  sid: string,
  uid: string,
  path: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const token = await signPlaybackToken({ sid, uid, path, iat: now, exp: now + 900 });
  const relative =
    "/api/public/v1/streaming/hls/" +
    path.split("/").map(encodeURIComponent).join("/") +
    "?sid=" +
    encodeURIComponent(sid) +
    "&token=" +
    encodeURIComponent(token);
  return new URL(relative, requestUrl).toString();
}

function remainingSeconds(balanceMinor: number, ratePerMinuteMinor: number): number {
  if (ratePerMinuteMinor <= 0) return 0;
  return Math.floor((balanceMinor * 60) / ratePerMinuteMinor);
}

export const Route = createFileRoute("/api/public/v1/sessions/start")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let rotatedWebCookie: string | null = null;
        try {
          // Signed-out visitors may start FREE titles as guests (no wallet, no account).
          // Paid titles are refused for guests further down, once the price is known.
          const guest = !hasBearerToken(request);
          const signedInUser = guest ? null : (await requireVerifiedViewer(request)).user;
          const user = { uid: signedInUser ? signedInUser.uid : await guestUidFor(request) };
          const body = await parseBody(request, bodySchema);
          const fs = await Firestore.create();
          if (guest && body.clientPlatform === "web") requireSameOrigin(request);
          if (body.clientPlatform === "web" && !guest) {
            requireSameOrigin(request);
            const refreshToken = readWebRefreshCookie(request);
            if (!refreshToken) {
              throw new ApiError(
                401,
                "WEB_SESSION_REQUIRED",
                "A secure website session is required for web playback.",
              );
            }
            await assertWebRefreshSessionActive(fs, refreshToken);
            const webSession = await refreshFirebaseWebSession(refreshToken);
            if (webSession.uid !== user.uid) {
              throw new ApiError(
                401,
                "WEB_SESSION_MISMATCH",
                "The website session does not match the signed-in account.",
              );
            }
            await rotateWebRefreshSession(
              fs,
              refreshToken,
              webSession.refreshToken,
              webSession.uid,
            );
            rotatedWebCookie = webRefreshCookie(webSession.refreshToken);
          }
          const responseHeaders = rotatedWebCookie
            ? { "set-cookie": rotatedWebCookie, "cache-control": "no-store", pragma: "no-cache" }
            : undefined;
          await enforceRateLimit(fs, "session-start:" + user.uid, { limit: 8, windowMs: 60_000 });
          if (signedInUser) await assertRiskStepUp(fs, user.uid, signedInUser.authTime);

          const idempotencyDigest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(user.uid + ":" + body.idempotencyKey),
          );
          const idempotencyId = Array.from(new Uint8Array(idempotencyDigest), (byte) =>
            byte.toString(16).padStart(2, "0"),
          ).join("");
          const idempotencyPath = "sessionStartRequests/" + idempotencyId;
          const priorRequest = await fs.getDoc(idempotencyPath);
          if (
            priorRequest &&
            priorRequest["uid"] === user.uid &&
            typeof priorRequest["sessionId"] === "string"
          ) {
            const priorSession = await fs.getDoc("sessions/" + priorRequest["sessionId"]);
            if (
              priorSession?.["active"] === true &&
              typeof priorSession["storagePath"] === "string"
            ) {
              const playbackUrl = await makePlaybackUrl(
                request.url,
                priorRequest["sessionId"],
                user.uid,
                priorSession["storagePath"],
              );
              const currentWallet = await getWallet(fs, user.uid);
              const balance = requireMinorUnitAmount(currentWallet.balanceMinor, "wallet balance");
              const rate = requirePerMinuteRate(
                priorSession["ratePerMinuteMinor"],
                "ratePerMinuteMinor",
              );
              const leaseToken = await signSessionLeaseToken({
                sid: priorRequest["sessionId"],
                seq: integer(priorSession["lastClientSequence"]) ?? 0,
                positionMs: integer(priorSession["lastPlaybackPositionMs"]) ?? 0,
                billedSeconds: integer(priorSession["billedSeconds"]) ?? 0,
                leaseExp: Math.floor(Date.now() / 1000) + 120,
              });
              return Response.json(
                {
                  sessionId: priorRequest["sessionId"],
                  playbackUrl,
                  leaseToken,
                  ratePerMinuteMinor: clientRateMinor(rate),
                  ratePerMinuteExactMinor: rate,
                  walletBalanceMinor: balance,
                  currency:
                    typeof priorSession["currency"] === "string"
                      ? (priorSession["currency"] as string)
                      : currentWallet.currency,
                  timeRemainingSeconds: remainingSeconds(balance, rate),
                  sessionTotalMinor: integer(priorSession["sessionTotalMinor"]) ?? 0,
                  active: true,
                },
                responseHeaders ? { headers: responseHeaders } : {},
              );
            }
            throw new ApiError(
              409,
              "IDEMPOTENCY_KEY_ALREADY_USED",
              "This session request has already been used.",
            );
          }

          if (body.clientPlatform !== "web" && !guest) {
            if (isPlayIntegrityConfigured()) {
              if (!body.integrityNonce || !body.integrityToken) {
                throw new ApiError(
                  400,
                  "PLAY_INTEGRITY_REQUIRED",
                  "A fresh Google Play Integrity attestation is required.",
                );
              }
              await verifyPlayIntegrityToken(body.integrityToken, body.integrityNonce);
              await consumeIntegrityChallenge(fs, body.integrityNonce, user.uid);
            } else if (body.integrityNonce) {
              // Play Integrity is not set up yet (for example, testing a sideloaded APK before the
              // Play Store release). The one-time challenge is still used up so it cannot be replayed.
              await consumeIntegrityChallenge(fs, body.integrityNonce, user.uid);
            }
          }

          let isPreviewGrant = false;
          if (body.previewToken) {
            try {
              const previewPayload = verifyPreviewToken(body.previewToken);
              const targetMatches =
                (previewPayload.targetType === "channel" &&
                  previewPayload.targetId === body.channelId) ||
                (previewPayload.targetType === "asset" &&
                  previewPayload.targetId === body.contentAssetId);
              isPreviewGrant =
                targetMatches &&
                previewPayload.granteeUid === user.uid &&
                previewPayload.isPreview === true;
            } catch {
              isPreviewGrant = false;
            }
          }

          const channel = await fs.getDoc("channels/" + body.channelId);
          if (
            !channel ||
            (!isPlaybackChannel(channel) && !isPreviewGrant) ||
            String(channel["status"] ?? "").toUpperCase() === "SUSPENDED"
          ) {
            throw new ApiError(
              404,
              "CHANNEL_NOT_AVAILABLE",
              "This channel is not available for playback.",
            );
          }
          const assetId =
            body.contentAssetId ??
            (typeof channel["currentAssetId"] === "string" ? channel["currentAssetId"] : "");
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId)) {
            throw new ApiError(
              409,
              "CHANNEL_NO_ACTIVE_ASSET",
              "This channel has no playable media asset.",
            );
          }

          const asset = await fs.getDoc("contentAssets/" + assetId);
          if (!asset || asset["channelId"] !== body.channelId || asset["status"] !== "ready") {
            throw new ApiError(
              409,
              "CONTENT_ASSET_NOT_READY",
              "The selected channel media is not ready for playback.",
            );
          }
          if (!isReleased(asset) && !isPreviewGrant) {
            throw new ApiError(
              409,
              "CONTENT_SCHEDULED",
              "This title isn't out yet. Check back at its release time.",
            );
          }
          if (asset["deliveryMode"] !== "bq_hosted") {
            throw new ApiError(
              503,
              "EXTERNAL_PROVIDER_PENDING",
              "This channel's external streaming provider adapter is not ready yet.",
            );
          }
          // Instant playback: an approved title still waiting for HLS plays its verified
          // uploaded MP4/WebM directly (progressive, with Range seeking through the proxy).
          const progressiveKey = isProgressiveLive(asset) ? progressiveSourceKey(asset) : null;
          const storagePath = progressiveKey ?? asset["storagePath"];
          const isDirectMp4 =
            typeof storagePath === "string" &&
            (storagePath.toLowerCase().endsWith(".mp4") ||
              (progressiveKey !== null && PROGRESSIVE_EXTENSION.test(storagePath)));
          const isHlsManifest =
            typeof storagePath === "string" && storagePath.toLowerCase().endsWith(".m3u8");
          if (
            typeof storagePath !== "string" ||
            !isSafeStoragePath(storagePath) ||
            !(isHlsManifest || isDirectMp4)
          ) {
            throw new ApiError(
              503,
              "STREAM_MANIFEST_NOT_CONFIGURED",
              "The channel's private streaming manifest is not configured.",
            );
          }

          const viewerDoc = guest ? null : await fs.getDoc(`users/${user.uid}`);
          const profile = userProfileFromDoc(viewerDoc);
          const viewerCustomPricing = readViewerCustomPricing(viewerDoc?.["customPricing"]);
          assertContentAgeEligibility(
            profile.adultEligible,
            channel["adultOnly"] === true || asset["adultOnly"] === true,
            asset["contentRating"] ?? channel["contentRating"],
          );
          // A user-selected account country is suitable for currency defaults, not proof of licensed
          // territory, so only the hosting edge's geolocation header is trusted. Titles licensed for
          // every territory ("*") play even when the edge sends no country.
          // Account country: owner-assigned test country, else the confirmed 3-day IP country
          // (falls back to the hosting edge's geolocation for brand-new accounts).
          const viewerCountry = await viewerCountryFor(fs, guest ? null : user.uid, request);
          const rights =
            asset["license"] && typeof asset["license"] === "object"
              ? (asset["license"] as Record<string, unknown>)
              : channel["license"] && typeof channel["license"] === "object"
                ? (channel["license"] as Record<string, unknown>)
                : null;
          const pricing = await getPricingConfig(fs);
          // A watch-party sponsor pays only for the party's own title.
          let billUid = user.uid;
          let watchPartyId: string | null = null;
          if (body.watchPartyId && !guest) {
            const party = await fs.getDoc("watch_parties/" + body.watchPartyId);
            const sameTitle =
              party &&
              party["channelId"] === body.channelId &&
              (!party["contentAssetId"] || party["contentAssetId"] === assetId);
            if (party && sameTitle) {
              watchPartyId = body.watchPartyId;
              billUid = body.payOwn ? user.uid : partyPayerFor(party, user.uid);
              if (billUid !== user.uid) {
                // The payer's wallet is empty: fall back to the viewer's own wallet straight away,
                // and stop that payer's offer for everyone in the room.
                const payerWallet = await fs.getDoc("wallets/" + billUid).catch(() => null);
                if (availableMinor(payerWallet) <= 0) {
                  await dropPartyPayer(fs, body.watchPartyId, billUid);
                  billUid = user.uid;
                }
              }
            }
          }
          const wallet = await getWallet(fs, billUid);
          const walletCurrency = wallet.currency;
          const assetRates =
            asset["ratePerMinuteByCurrency"] && typeof asset["ratePerMinuteByCurrency"] === "object"
              ? (asset["ratePerMinuteByCurrency"] as Record<string, unknown>)
              : {};
          const channelRates =
            channel["ratePerMinuteByCurrency"] &&
            typeof channel["ratePerMinuteByCurrency"] === "object"
              ? (channel["ratePerMinuteByCurrency"] as Record<string, unknown>)
              : {};
          const configuredAssetRates =
            pricing["assetRatesById"] && typeof pricing["assetRatesById"] === "object"
              ? ((pricing["assetRatesById"] as Record<string, Record<string, unknown>>)[assetId] ??
                {})
              : {};
          const configuredChannelRates =
            pricing["channelRatesById"] && typeof pricing["channelRatesById"] === "object"
              ? ((pricing["channelRatesById"] as Record<string, Record<string, unknown>>)[
                  body.channelId
                ] ?? {})
              : {};
          const currencySpecificRate =
            configuredAssetRates[walletCurrency] ??
            configuredChannelRates[walletCurrency] ??
            // The owner's price for the viewer's country, when set in their wallet currency.
            titleCountryRateMinor(asset, viewerCountry, walletCurrency) ??
            assetRates[walletCurrency] ??
            channelRates[walletCurrency];

          // Batch N24 "Must pay": every playback grant requires an active hold and sufficient balance,
          // or an explicit owner-set free price rule on that title/asset/channel.
          // Channels or assets cannot bypass billing simply by setting paid: false.
          // Private previews (preview playback grants) are unbilled and never public.
          const isExplicitOwnerFree =
            currencySpecificRate === 0 ||
            // The Zillionaire gave this viewer a free custom price.
            customPriceIsFree(viewerCustomPricing, walletCurrency) ||
            // Approved as "Free in every region" in the approvals inbox.
            asset["pricingMode"] === "free" ||
            (pricing.promoPricingWindows &&
              pricing.promoPricingWindows.some(
                (p) =>
                  p.active &&
                  p.overrideRateMinor === 0 &&
                  (p.targetType === "global" ||
                    (p.targetType === "movie" && p.targetId === assetId) ||
                    (p.targetType === "channel" && p.targetId === body.channelId)),
              ));

          const paidPlayback = !isExplicitOwnerFree && !isPreviewGrant;
          if (paidPlayback && guest) throw SIGN_IN_FOR_PAID_PLAYBACK();

          // The countries the uploader chose for this title.
          if (!isPreviewGrant && !isAvailableInRegion(asset["regionAvailability"], viewerCountry)) {
            throw new ApiError(403, "GEO_BLOCKED", "This video is not available in your country.");
          }
          assertContentPlaybackRights({
            contentStatus: asset["contentStatus"] ?? channel["contentStatus"] ?? "published",
            license: rights,
            viewerCountry,
            platform: body.clientPlatform as PlaybackPlatform,
            paidPlayback,
            privatePreview: isPreviewGrant,
            ownershipDeclaration: asset["ownershipDeclaration"] === true,
            copyrightDeclaration: asset["copyrightDeclaration"] === true,
          });
          const singlePriceCurrency =
            typeof asset["currency"] === "string"
              ? (asset["currency"] as string)
              : typeof channel["currency"] === "string"
                ? (channel["currency"] as string)
                : "NGN";
          const channelCurrency =
            typeof currencySpecificRate === "number" ? walletCurrency : singlePriceCurrency;
          if (paidPlayback && channelCurrency !== walletCurrency) {
            throw new ApiError(
              409,
              "CHANNEL_CURRENCY_MISMATCH",
              "This channel is not priced in your wallet currency.",
            );
          }
          const currency = paidPlayback ? channelCurrency : walletCurrency;
          const rateDefaults = pricing["defaultRatePerMinuteByCurrency"];
          const defaultRate =
            rateDefaults && typeof rateDefaults === "object"
              ? (rateDefaults as Record<string, unknown>)[currency]
              : undefined;
          const normalRatePerMinuteMinor = paidPlayback
            ? requirePerMinuteRate(
                currencySpecificRate ??
                  asset["ratePerMinuteMinor"] ??
                  channel["ratePerMinuteMinor"] ??
                  defaultRate ??
                  (currency === "NGN" ? pricing["defaultRatePerMinuteMinor"] : undefined),
                "ratePerMinuteMinor",
              )
            : 0;
          // A custom price the Zillionaire set for this viewer replaces the normal rate.
          const customRate = applyViewerCustomPrice(
            normalRatePerMinuteMinor,
            viewerCustomPricing,
            currency,
          );
          const ratePerMinuteMinor =
            paidPlayback && customRate > 0 ? customRate : normalRatePerMinuteMinor;
          if (paidPlayback && !(ratePerMinuteMinor > 0)) {
            throw new ApiError(
              503,
              "CHANNEL_PRICE_INVALID",
              "This paid channel does not have a valid per-minute price.",
            );
          }
          const minimumBalances = pricing["minimumSessionBalanceByCurrency"];
          const configuredMinimum =
            minimumBalances && typeof minimumBalances === "object"
              ? (minimumBalances as Record<string, unknown>)[currency]
              : undefined;
          const assetMinimums =
            asset["minimumBalanceByCurrency"] &&
            typeof asset["minimumBalanceByCurrency"] === "object"
              ? (asset["minimumBalanceByCurrency"] as Record<string, unknown>)
              : {};
          const channelMinimums =
            channel["minimumBalanceByCurrency"] &&
            typeof channel["minimumBalanceByCurrency"] === "object"
              ? (channel["minimumBalanceByCurrency"] as Record<string, unknown>)
              : {};
          // Older channels/assets and pricing config may store the minimum as
          // missing, null, a numeric string or a fractional number. None of those
          // should block playback with a raw validation error. Use the first
          // usable value (rounded UP so we never let a session start below the
          // configured floor) and otherwise fall back to one minute of playback.
          const toMinimumMinor = (value: unknown): number | undefined => {
            const num =
              typeof value === "number"
                ? value
                : typeof value === "string" && value.trim() !== ""
                  ? Number(value)
                  : Number.NaN;
            if (!Number.isFinite(num) || num < 0) return undefined;
            const rounded = Math.ceil(num);
            return Number.isSafeInteger(rounded) ? rounded : undefined;
          };
          const minimumCandidates: unknown[] = [
            assetMinimums[currency],
            channelMinimums[currency],
            asset["minimumBalanceMinor"],
            channel["minimumBalanceMinor"],
            configuredMinimum,
            currency === "NGN" ? pricing["minimumSessionBalanceMinor"] : undefined,
          ];
          let resolvedMinimum: number | undefined;
          for (const candidate of minimumCandidates) {
            resolvedMinimum = toMinimumMinor(candidate);
            if (resolvedMinimum !== undefined) break;
          }
          const minimumBalanceMinor = paidPlayback
            ? requireMinorUnitAmount(
                resolvedMinimum ??
                  Math.max(Math.ceil(ratePerMinuteMinor), currency === "NGN" ? 0 : 100),
                "minimumBalanceMinor",
              )
            : 0;
          const balanceMinor = requireMinorUnitAmount(wallet.balanceMinor, "wallet balance");
          if (paidPlayback && balanceMinor < minimumBalanceMinor) {
            throw new ApiError(
              402,
              "INSUFFICIENT_FUNDS",
              "Your wallet balance is too low to start this channel.",
            );
          }
          const configuredDailyLimits =
            pricing["dailySpendLimitByCurrency"] &&
            typeof pricing["dailySpendLimitByCurrency"] === "object"
              ? (pricing["dailySpendLimitByCurrency"] as Record<string, unknown>)
              : {};
          const configuredDailyLimit = configuredDailyLimits[currency];
          const dailySpendLimitMinor =
            wallet.dailySpendLimitMinor ??
            (configuredDailyLimit === undefined
              ? null
              : requireMinorUnitAmount(configuredDailyLimit, "dailySpendLimitMinor"));
          if (
            paidPlayback &&
            dailySpendLimitMinor !== null &&
            wallet.spentTodayMinor >= dailySpendLimitMinor
          ) {
            throw new ApiError(
              402,
              "DAILY_SPEND_LIMIT_REACHED",
              "Your daily viewing limit has been reached.",
            );
          }

          const channelOwnerUid =
            typeof channel["ownerUid"] === "string" ? channel["ownerUid"] : "";
          // Backward compatibility for platform live channels created before
          // ownerUid was corrected to "platform". They must not require the
          // Zillionaire owner personal producer settlement account.
          const platformOwned =
            channelOwnerUid === "platform" ||
            (channel["type"] === "platform" && channel["deliveryMode"] === "live_hls");
          const producerUid = platformOwned ? "" : channelOwnerUid;
          if (!platformOwned && !/^[A-Za-z0-9_-]{1,128}$/.test(producerUid)) {
            throw new ApiError(
              503,
              "CHANNEL_OWNER_INVALID",
              "The channel owner is not configured for revenue settlement.",
            );
          }
          const producer = producerUid ? await fs.getDoc("producers/" + producerUid) : null;
          if (producerUid && !producer) {
            throw new ApiError(
              503,
              "PRODUCER_ACCOUNT_MISSING",
              "The channel producer account is not available.",
            );
          }
          const configuredShares =
            pricing["producerShareBpsByChannel"] &&
            typeof pricing["producerShareBpsByChannel"] === "object"
              ? (pricing["producerShareBpsByChannel"] as Record<string, unknown>)
              : {};
          // Producer title channels carry no split of their own; fall back to the platform-wide
          // default producer share so approved producer titles always play.
          // A share set on the title itself (at approval or later in Zillionaire) wins.
          const titleShare =
            typeof asset["producerShareBps"] === "number" &&
            Number.isInteger(asset["producerShareBps"]) &&
            asset["producerShareBps"] >= 0 &&
            asset["producerShareBps"] <= 10_000
              ? asset["producerShareBps"]
              : undefined;
          const explicitShare =
            titleShare ??
            configuredShares[body.channelId] ??
            channel["producerShareBps"] ??
            pricing["defaultProducerShareBps"];
          const shareBps = platformOwned
            ? 0
            : integer(explicitShare ?? (await getPlatformSettings(fs)).defaultProducerShareBps);
          if (shareBps === null || shareBps > 10_000) {
            throw new ApiError(
              503,
              "REVENUE_SPLIT_INVALID",
              "The channel revenue split is not configured correctly.",
            );
          }

          const sessionId = crypto.randomUUID().replace(/-/g, "");
          const streamConfiguration = progressiveKey
            ? await loadSourceStorageConfiguration(fs, withSourceBinding(asset))
            : await loadStreamStorageConfiguration(fs, asset, assetId, sessionId);
          const assetBinding = resolveAssetStreamBinding(asset, assetId);
          // Any approved storage location plays, not only the original Lovable bucket.
          if (!isPlayableStorageDestination(streamConfiguration)) {
            throw new ApiError(
              503,
              "STREAM_DESTINATION_UNAVAILABLE",
              "The streaming location is not ready for playback.",
            );
          }
          if (!progressiveKey && !storagePath.startsWith(assetBinding.objectPrefix + "/")) {
            throw new ApiError(
              503,
              "STREAM_MANIFEST_NOT_CONFIGURED",
              "The channel's streaming manifest does not match its assigned storage location.",
            );
          }
          const storedBitrate =
            integer(asset["streamBitrateBps"]) ?? integer(asset["averageBitrateBps"]);
          const streamBitrateBps =
            storedBitrate !== null && storedBitrate >= 64_000 && storedBitrate <= 25_000_000
              ? storedBitrate
              : 1_500_000;
          // Reserve the whole expected asset before granting playback so a
          // viewer is not cut off when a free allowance is reached mid-film.
          const sourceSizeBytes = integer(asset["actualSizeBytes"]);
          const initialEgressBytes =
            progressiveKey && sourceSizeBytes !== null && sourceSizeBytes > 0
              ? sourceSizeBytes // a progressive play-through reads the uploaded file once
              : estimateExpectedPlaybackBytes({
                  ...asset,
                  streamBitrateBps,
                });

          const now = new Date();
          const nowIso = now.toISOString();
          const budgetMonth = nowIso.slice(0, 7);
          const monthlyUsagePath = "walletMonthlyUsage/" + billUid + "_" + budgetMonth;
          const playbackUrl = await makePlaybackUrl(request.url, sessionId, user.uid, storagePath);
          const egressGrant = await reserveExpectedStorageEgress(
            fs,
            streamConfiguration.metadata,
            sessionId,
            initialEgressBytes,
          );
          const activeSessionsPath = "activeSessions/" + user.uid;
          const walletPath = "wallets/" + billUid;
          const holdPath = "walletHolds/" + sessionId;
          const configuredSessionLimit = integer(pricing["maxConcurrentSessions"]);
          const maxConcurrentSessions =
            configuredSessionLimit !== null &&
            configuredSessionLimit >= 1 &&
            configuredSessionLimit <= 5
              ? configuredSessionLimit
              : 2;
          const sessionFields = {
            uid: user.uid,
            payerUid: billUid,
            watchPartyId,
            channelId: body.channelId,
            contentAssetId: assetId,
            producerUid: producerUid || null,
            producerShareBps: shareBps,
            deliveryMode: "bq_hosted",
            storagePath,
            playbackUrl,
            clientPlatform: body.clientPlatform,
            viewerCountry,
            streamDestinationId: streamConfiguration.metadata.destinationId,
            replicaId:
              progressiveKey ||
              streamConfiguration.metadata.destinationId === assetBinding.streamDestinationId
                ? null
                : streamConfiguration.metadata.destinationId,
            playbackProtocol: progressiveKey ? "progressive" : "hls",
            streamBitrateBps,
            streamQualityCap: egressGrant.qualityCap,
            storageEgressReservationId: sessionId,
            storageEgressGroupId: streamConfiguration.metadata.accountGroup,
            initialExpectedEgressBytes: initialEgressBytes,
            ratePerMinuteMinor,
            currency,
            paidPlayback,
            privatePreview: isPreviewGrant,
            guest,
            dailySpendLimitMinor,
            status: "active",
            active: true,
            startedAt: nowIso,
            lastHeartbeatAt: nowIso,
            lastClientSequence: 0,
            lastPlaybackState: "idle",
            lastPlaybackPositionMs: 0,
            billedSeconds: 0,
            sessionTotalMinor: 0,
            walletBalanceMinor: balanceMinor,
            walletHoldMinor: 0,
            pricingVersion: pricing.version,
            licenseValidUntil: rights?.["validUntil"] ?? null,
          };
          let committedBalanceMinor = balanceMinor;
          try {
            await fs.transact(
              [idempotencyPath, activeSessionsPath, walletPath, holdPath, monthlyUsagePath],
              (docs) => {
                if (docs[0])
                  throw new ApiError(
                    409,
                    "IDEMPOTENCY_KEY_ALREADY_USED",
                    "This session request has already been used.",
                  );
                const activeSessionDoc = docs[1] ?? {};
                const currentWallet = docs[2] ?? {};
                const monthlyUsage = docs[4] ?? {};
                const currentBalance =
                  currentWallet["balanceMinor"] === undefined
                    ? 0
                    : requireMinorUnitAmount(currentWallet["balanceMinor"], "wallet balance");
                const heldBalance = integer(currentWallet["heldBalanceMinor"]) ?? 0;
                const today = nowIso.slice(0, 10);
                const spentToday =
                  currentWallet["spentDate"] === today
                    ? (integer(currentWallet["spentTodayMinor"]) ?? 0)
                    : 0;
                const dailyLimit =
                  typeof currentWallet["dailySpendLimitMinor"] === "number"
                    ? currentWallet["dailySpendLimitMinor"]
                    : dailySpendLimitMinor;
                const dailyRemaining =
                  typeof dailyLimit === "number" && Number.isSafeInteger(dailyLimit)
                    ? Math.max(0, dailyLimit - spentToday)
                    : Number.MAX_SAFE_INTEGER;
                const monthlyBudget = integer(currentWallet["monthlyBudgetMinor"]) ?? 0;
                const monthlySpent = integer(monthlyUsage["spentMinor"]) ?? 0;
                const monthlyRemaining =
                  monthlyBudget > 0
                    ? Math.max(0, monthlyBudget - monthlySpent)
                    : Number.MAX_SAFE_INTEGER;
                if (paidPlayback && monthlyRemaining <= 0) {
                  throw new ApiError(
                    402,
                    "MONTHLY_BUDGET_REACHED",
                    "Your monthly viewing budget has been reached.",
                  );
                }
                const targetHoldMinor =
                  ratePerMinuteMinor > 0
                    ? Math.min(
                        Number.MAX_SAFE_INTEGER,
                        Math.max(1, Math.ceil(ratePerMinuteMinor * 10)),
                        dailyRemaining,
                        monthlyRemaining,
                      )
                    : 0;
                const hold = initialSessionHold(currentBalance, heldBalance, targetHoldMinor);
                if (paidPlayback && hold.holdMinor < 1) {
                  throw new ApiError(
                    402,
                    "INSUFFICIENT_AVAILABLE_BALANCE",
                    "Your available wallet balance is already reserved by another viewing session.",
                  );
                }
                if (
                  typeof currentWallet["currency"] === "string" &&
                  currentWallet["currency"] !== currency
                ) {
                  throw new ApiError(
                    409,
                    "WALLET_CURRENCY_MISMATCH",
                    "The wallet currency changed while playback was starting.",
                  );
                }
                const nowMs = now.getTime();
                const liveSessions = acquireSessionLease(
                  activeSessionDoc["sessions"],
                  sessionId,
                  nowMs,
                  maxConcurrentSessions,
                );
                if (!liveSessions) {
                  throw new ApiError(
                    409,
                    "CONCURRENT_SESSION_LIMIT",
                    "Your account is already using the maximum number of concurrent playback sessions.",
                  );
                }
                committedBalanceMinor = currentBalance;
                const committedSessionFields = {
                  ...sessionFields,
                  walletBalanceMinor: currentBalance,
                  walletHoldMinor: hold.holdMinor,
                };
                return {
                  result: undefined,
                  // Guests have no wallet; their free session writes no wallet or hold.
                  writes: withoutGuestWalletWrites(
                    [
                      {
                        update: {
                          name: fs.docName("sessions/" + sessionId),
                          fields: encodeFields(committedSessionFields),
                        },
                        currentDocument: { exists: false },
                      },
                      {
                        update: {
                          name: fs.docName(idempotencyPath),
                          fields: encodeFields({ uid: user.uid, sessionId, createdAt: nowIso }),
                        },
                        currentDocument: { exists: false },
                      },
                      {
                        update: {
                          name: fs.docName(activeSessionsPath),
                          fields: encodeFields({ sessions: liveSessions, updatedAt: nowIso }),
                        },
                        updateMask: { fieldPaths: ["sessions", "updatedAt"] },
                        ...(docs[1] ? {} : { currentDocument: { exists: false } }),
                      },
                      {
                        update: {
                          name: fs.docName(walletPath),
                          fields: encodeFields({
                            balanceMinor: currentBalance,
                            heldBalanceMinor: hold.heldBalanceMinor,
                            currency,
                            updatedAt: nowIso,
                          }),
                        },
                        updateMask: {
                          fieldPaths: ["balanceMinor", "heldBalanceMinor", "currency", "updatedAt"],
                        },
                        ...(docs[2] ? {} : { currentDocument: { exists: false } }),
                      },
                      {
                        update: {
                          name: fs.docName(holdPath),
                          fields: encodeFields({
                            uid: user.uid,
                            payerUid: billUid,
                            sessionId,
                            amountMinor: hold.holdMinor,
                            currency,
                            status: hold.holdMinor > 0 ? "active" : "released",
                            expiresAt:
                              hold.holdMinor > 0
                                ? new Date(now.getTime() + 120_000).toISOString()
                                : null,
                            createdAt: nowIso,
                            updatedAt: nowIso,
                          }),
                        },
                        currentDocument: { exists: false },
                      },
                    ],
                    guest,
                    [fs.docName(walletPath), fs.docName(holdPath)],
                  ),
                };
              },
            );
          } catch (error) {
            await releaseExpectedStorageEgress(fs, sessionId).catch(() => undefined);
            throw error;
          }

          const leaseToken = await signSessionLeaseToken({
            sid: sessionId,
            seq: 0,
            positionMs: 0,
            billedSeconds: 0,
            leaseExp: Math.floor(Date.now() / 1000) + 120,
          });
          if (!guest) await recordRiskSignal(fs, user.uid, "session_start");
          // One view per viewer per title (account uid, or guest IP + browser hash).
          if (!isPreviewGrant) {
            await recordUniqueView(fs, assetId, user.uid).catch((error) =>
              console.warn("[views] unique view not recorded", String(error).slice(0, 120)),
            );
          }
          return Response.json(
            {
              sessionId,
              playbackUrl,
              protocol: progressiveKey ? "progressive" : "hls",
              leaseToken,
              // Whole units for older apps; the exact per-minute price is ratePerMinuteExactMinor.
              ratePerMinuteMinor: clientRateMinor(ratePerMinuteMinor),
              ratePerMinuteExactMinor: ratePerMinuteMinor,
              paidPlayback,
              walletBalanceMinor: committedBalanceMinor,
              currency,
              timeRemainingSeconds: remainingSeconds(committedBalanceMinor, ratePerMinuteMinor),
              sessionTotalMinor: 0,
              active: true,
              payerUid: billUid,
              ...(watchPartyId ? { watchPartyId } : {}),
            },
            { status: 201, ...(responseHeaders ? { headers: responseHeaders } : {}) },
          );
        } catch (error) {
          const response = errorBody(error);
          if (!rotatedWebCookie) return response;
          const headers = new Headers(response.headers);
          headers.set("set-cookie", rotatedWebCookie);
          headers.set("cache-control", "no-store");
          headers.set("pragma", "no-cache");
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        }
      },
    },
  },
});
