/**
 * Serves approved BQ SQWAD ads to everyone — signed-in or not — on the website and
 * the Android app, and issues a signed view token with every ad served.
 */
import { ApiError, type Firestore } from "@/lib/server/firebase-admin";
import { adultForAds, requireUser } from "@/lib/server/api";
import { requireAppCheck } from "@/lib/server/firebase-app-check";
import { detectCountryFromRequest } from "@/lib/server/country-detection";
import { viewerCountryFor } from "@/lib/server/residency";
import { isAdSuitableForViewer } from "@/lib/server/ads-policy";
import { adCtaLabel } from "@/lib/ad-cta";
import { readAdRating, type AdRating } from "@/lib/ad-rating";
import { numberSpots, readAdSpots, type NumberedAdSpot } from "@/lib/ad-spots";
import { trailerAbsoluteUrl } from "@/lib/server/trailers";
import { canKidsProfileReceiveAds } from "@/lib/server/kids-mode";
import { signViewToken, viewerKeyFor } from "@/lib/server/ads-account";
import {
  AD_PLACEMENTS_DOC,
  AD_PRICES_DOC,
  audienceAllows,
  expireCampaign,
  isCountryOpenForAds,
  isExpired,
  readPlacementConfig,
  readPriceConfig,
  type PlacementSetting,
  type PlacementSlot,
} from "@/lib/server/self-serve-ads";

export type Viewer = {
  uid: string | null;
  key: string;
  country: string;
  /** May see ads rated 18: signed in and 18+ by the date of birth given at registration. */
  adultEligible: boolean;
  userDoc: Record<string, unknown> | null;
  /**
   * False for a signed-out visitor whose browser or app could not prove it is genuine
   * (App Check). They still see ads, but their views are not counted or charged.
   */
  countable: boolean;
};

/** Signed-in when a valid sign-in token is sent; otherwise a signed-out visitor. */
/**
 * Signed-out visitors: the host's location header when there is one, otherwise a cached IP
 * lookup (capped at 3 seconds), so guests on any host still get ads for their country.
 */
async function guestCountry(request: Request): Promise<string> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
  const country = await Promise.race([
    detectCountryFromRequest(request).catch(() => null),
    timeout,
  ]);
  return country ?? "";
}

export async function resolveViewer(fs: Firestore, request: Request): Promise<Viewer> {
  let uid: string | null = null;
  if (request.headers.get("authorization")?.startsWith("Bearer ")) {
    try {
      uid = (await requireUser(request)).uid;
    } catch {
      uid = null; // An expired sign-in still sees ads, as a signed-out visitor.
    }
  }
  // Signed-out visitors always see ads. When App Check is switched on and this visitor's
  // browser or app could not pass it, the ads still show but the views are not charged.
  let countable = true;
  if (!uid) {
    try {
      await requireAppCheck(request);
    } catch {
      countable = false;
    }
  }
  const userDoc = uid ? await fs.getDoc("users/" + uid).catch(() => null) : null;
  const country = uid
    ? await viewerCountryFor(fs, uid, request, userDoc)
    : await guestCountry(request);
  return {
    uid,
    key: await viewerKeyFor(request, uid),
    country,
    adultEligible: uid ? adultForAds(userDoc) : false,
    userDoc,
    countable,
  };
}

/** A producer promoting their own approved title (not a paid business ad). */
export function isProducerPromotion(row: Record<string, unknown>): boolean {
  return row["format"] === "promo";
}

export type ServedAd = {
  id: string;
  format: "banner" | "video" | "promo";
  /** Producer promotions: a poster banner, or a video that plays the title's free trailer. */
  promoStyle: "banner" | "video" | null;
  title: string;
  advertiserName: string;
  creativeUrl: string;
  videoUrl: string | null;
  durationSeconds: number;
  clickUrl: string | null;
  /** The button the uploader picked for this ad. */
  ctaLabel: string;
  assetId: string | null;
  /** Set when the ad points at a BQ SQWAD TV title or channel: the app opens it inside the app. */
  appAssetId: string | null;
  appChannelId: string | null;
  /** When the ad was approved; newer ads are shown first. */
  approvedAt: string | null;
  /** "all" or "18": ads rated 18 only reach viewers who are 18+ by their registration. */
  ageRating: AdRating;
  viewToken: string | null;
};

/** Most ads sent to one page at a time, shared out between its banner and video-card places. */
const SERVED_POOL_SIZE = 60;

/** Ads approved within this long go first in every place. */
const NEW_AD_MS = 3 * 24 * 60 * 60 * 1000;

const approvedTime = (row: Record<string, unknown>) => {
  const value = row["approvedAt"] ?? row["activatedAt"] ?? row["updatedAt"] ?? row["createdAt"];
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : 0;
};

/** Newly approved ads first (newest on top), then everything else in a fresh random order. */
export function orderForServing<T extends Record<string, unknown>>(
  rows: T[],
  now = Date.now(),
): T[] {
  const fresh = rows
    .filter((row) => now - approvedTime(row) < NEW_AD_MS)
    .sort((a, b) => approvedTime(b) - approvedTime(a));
  const rest = rows.filter((row) => now - approvedTime(row) >= NEW_AD_MS);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  return [...fresh, ...rest];
}

const SITE_LINK = /^https:\/\/(?:www\.)?tv\.bqsqwad\.com\/(content|channels)\/([\w-]{1,128})/i;

/** A title's channel, remembered for a few minutes so serving stays fast. */
const titleChannels = new Map<string, { at: number; channelId: string | null }>();
async function channelForTitle(fs: Firestore, assetId: string): Promise<string | null> {
  const cached = titleChannels.get(assetId);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.channelId;
  const asset = await fs.getDoc("contentAssets/" + assetId).catch(() => null);
  const channelId =
    typeof asset?.["channelId"] === "string" && asset["channelId"] ? asset["channelId"] : null;
  titleChannels.set(assetId, { at: Date.now(), channelId });
  return channelId;
}

/** Where a tap on the ad goes inside the app, when it points at BQ SQWAD TV itself. */
async function appTarget(
  fs: Firestore,
  assetId: string | null,
  clickUrl: string | null,
): Promise<{ appAssetId: string | null; appChannelId: string | null }> {
  const match = clickUrl ? SITE_LINK.exec(clickUrl) : null;
  if (match?.[1]?.toLowerCase() === "channels") {
    return { appAssetId: null, appChannelId: match[2] ?? null };
  }
  const titleId = match?.[2] ?? assetId;
  if (!titleId) return { appAssetId: null, appChannelId: null };
  const channelId = await channelForTitle(fs, titleId);
  return channelId
    ? { appAssetId: titleId, appChannelId: channelId }
    : { appAssetId: null, appChannelId: null };
}

const https = (value: unknown) =>
  typeof value === "string" && /^https:\/\//i.test(value) ? value : null;

export async function serveAds(
  fs: Firestore,
  request: Request,
  slot: PlacementSlot,
  platform: "web" | "android",
): Promise<{
  setting: PlacementSetting;
  ads: ServedAd[];
  /** This platform's ad places, numbered so each one shows its own share of the ads. */
  spots: NumberedAdSpot[];
  country: string | null;
  signedIn: boolean;
}> {
  const viewer = await resolveViewer(fs, request);
  const [rawPlacements, rawPrices, adSettings] = await Promise.all([
    fs.getDoc(AD_PLACEMENTS_DOC),
    fs.getDoc(AD_PRICES_DOC),
    fs.getDoc("config/adSettings").catch(() => null),
  ]);
  const setting = readPlacementConfig(rawPlacements)[slot];
  const empty = {
    setting,
    ads: [] as ServedAd[],
    spots: numberSpots(readAdSpots(rawPlacements?.["spots"]), platform),
    country: viewer.country || null,
    signedIn: !!viewer.uid,
  };
  // Nothing pops up over the screen any more: video ads and promotions play inside the page,
  // sliding between each other with the banners.
  if (slot === "interstitial") return empty;
  if (!setting.enabled) return empty;
  if (slot === "app_banner" && platform !== "android") return empty;
  const prices = readPriceConfig(rawPrices);
  // A country the Zillionaire switched off gets no ads. When the viewer's country cannot be
  // worked out, ads that run everywhere still show instead of nothing at all.
  if (viewer.country && !isCountryOpenForAds(prices, viewer.country)) return empty;
  if (viewer.userDoc) {
    const doc = viewer.userDoc;
    const isKid =
      doc["childProfile"] === true || doc["childMode"] === true || doc["profileType"] === "child";
    if (!canKidsProfileReceiveAds(isKid)) return empty;
    if (adSettings?.["paidViewersAdFree"] === true) {
      const paid =
        doc["hasPaidSubscription"] === true ||
        doc["isPaidViewer"] === true ||
        (Array.isArray(doc["roleTags"]) && doc["roleTags"].includes("subscriber"));
      if (paid) return empty;
    }
  }

  const rows = await fs.query("adCampaigns", {
    filters: [{ field: "status", op: "EQUAL", value: "ACTIVE" }],
    limit: 300,
  });
  const now = Date.now();
  const expired: string[] = [];
  const eligible = rows.filter((row) => {
    if (row["selfServe"] !== true) return false;
    if (isExpired(row, now)) {
      expired.push(row.__id);
      return false;
    }
    const paused = Array.isArray(row["pausedCountries"])
      ? (row["pausedCountries"] as string[])
      : [];
    // A producer promoting their own title is not a normal ad: it needs no ARCON
    // certificate, so it also shows to viewers in Nigeria.
    const rules = isProducerPromotion(row) ? { ...row, excludedTerritoryCodes: [] } : row;
    return (
      Array.isArray(row["platforms"]) &&
      row["platforms"].includes(platform) &&
      Array.isArray(row["placements"]) &&
      // Older video ads and promotions were booked for the pop-up; they now show in the page.
      (row["placements"].includes(slot) || row["placements"].includes("interstitial")) &&
      !!https(row["creativeUrl"]) &&
      (row["format"] !== "video" || !!https(row["videoUrl"])) &&
      !(viewer.country && paused.includes(viewer.country)) &&
      audienceAllows(row, !!viewer.uid) &&
      isAdSuitableForViewer(rules, viewer.adultEligible, viewer.country)
    );
  });
  // Ads whose end date passed disappear and their unused budget goes back.
  await Promise.all(expired.slice(0, 5).map((id) => expireCampaign(fs, id)));

  // Every approved ad gets a turn: the page spreads them across its ad places (each place
  // rotates its own share). Newly approved ads come first so they show straight away.
  const picked = orderForServing(eligible).slice(
    0,
    Math.max(SERVED_POOL_SIZE, setting.maxAdsInRotation),
  );
  // In-app links are worked out for every ad at once.
  const targets = await Promise.all(
    picked.map((row) =>
      appTarget(
        fs,
        typeof row["assetId"] === "string" ? row["assetId"] : null,
        https(row["clickUrl"]),
      ),
    ),
  );
  const ads: ServedAd[] = [];
  for (const [k, row] of picked.entries()) {
    let viewToken: string | null = null;
    // Advertisers (and the admin who approved it) see their own live ad, but their own views
    // are never counted or charged.
    const ownAd = !!viewer.uid && row["advertiserUid"] === viewer.uid;
    if (!ownAd && viewer.countable) {
      try {
        viewToken = await signViewToken({
          c: row.__id,
          v: viewer.key,
          k: viewer.country,
          s: slot,
          p: platform,
          t: Date.now(),
        });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
      }
    }
    const promotion = isProducerPromotion(row);
    const promoStyle: ServedAd["promoStyle"] = promotion
      ? row["promoStyle"] === "video"
        ? "video"
        : "banner"
      : null;
    const assetId = typeof row["assetId"] === "string" ? row["assetId"] : null;
    const clickUrl = https(row["clickUrl"]);
    const target = targets[k] ?? { appAssetId: null, appChannelId: null };
    const videoUrl =
      https(row["videoUrl"]) ??
      (promoStyle === "video" && assetId ? trailerAbsoluteUrl(assetId, request) : null);
    ads.push({
      id: row.__id,
      format: (row["format"] as ServedAd["format"]) ?? "banner",
      promoStyle,
      title: typeof row["title"] === "string" ? row["title"] : "Sponsored",
      advertiserName: typeof row["advertiserName"] === "string" ? row["advertiserName"] : "",
      creativeUrl: row["creativeUrl"] as string,
      videoUrl: promotion && promoStyle !== "video" ? null : videoUrl,
      durationSeconds: typeof row["durationSeconds"] === "number" ? row["durationSeconds"] : 15,
      clickUrl,
      ctaLabel: adCtaLabel(row["ctaLabel"], row["format"] as string),
      assetId,
      ...target,
      approvedAt: typeof row["approvedAt"] === "string" ? row["approvedAt"] : null,
      ageRating: row["adultOnly"] === true ? "18" : readAdRating(row["ageRating"]),
      viewToken,
    });
  }
  return { ...empty, ads };
}
