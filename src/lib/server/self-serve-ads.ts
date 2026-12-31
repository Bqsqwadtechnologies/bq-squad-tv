/**
 * BQ SQWAD Ads — self-serve advertiser and producer campaigns.
 *
 * Money rules:
 * - Every advertiser has an ads account (`adAccounts/{uid}`), separate from the
 *   viewing wallet. It is created automatically with their first ad and funded
 *   with Paystack deposits. Its currency follows the advertiser's country.
 * - Submitting a campaign reserves its full budget (views x highest per-view price
 *   among its countries) from the ads account.
 * - Every counted view is charged at the locked price for the viewer's country,
 *   tracked in micro-minor units (1/1,000,000 of a kobo/cent) so tiny per-view
 *   prices never round away.
 * - Stopping, rejecting, expiring or completing a campaign returns the unspent part
 *   of the reservation to the ads account. A closed campaign never charges again.
 */
import {
  ApiError,
  encodeFields,
  type Firestore,
  type FirestoreWrite,
} from "@/lib/server/firebase-admin";
import { minorUnitDigits, normalizeCountryCode } from "@/lib/server/currency";
import { usdRates } from "@/lib/server/residency";
import { readAdRating } from "@/lib/ad-rating";

export const MICRO = 1_000_000;
export const AD_PRICES_DOC = "config/adCountryPrices";
export const AD_PLACEMENTS_DOC = "config/adPlacements";
export const AD_ACCOUNTS = "adAccounts";
export const AD_LEDGER = "adLedger";
export const NIGERIA = "NG";

export type AdFormat = "banner" | "video" | "promo";
export type SelfServeStatus =
  "AWAITING_FUNDS" | "PENDING_REVIEW" | "ACTIVE" | "PAUSED" | "STOPPED" | "REJECTED" | "COMPLETED";
export type AdAudience = "everyone" | "signed_in" | "signed_out";
export const AD_AUDIENCES: AdAudience[] = ["everyone", "signed_in", "signed_out"];

export type CountryPrice = {
  currency: string;
  /** Price for 1,000 counted banner views, in minor units of `currency`. */
  bannerCpmMinor: number;
  /** Price for 1,000 counted video views, in minor units of `currency`. */
  videoCpmMinor: number;
  /** When false, no BQ SQWAD ad shows to viewers in this country and advertisers cannot pick it. */
  enabled: boolean;
};

export type AdPriceConfig = {
  defaultPrice: CountryPrice;
  countries: Record<string, CountryPrice>;
  /** Smallest campaign, counted across all chosen countries together. */
  minViews: number;
  /** Smallest ads-account deposit, in US cents; shown in each advertiser's own currency. */
  minDepositUsdCents: number;
  /** Longest a campaign may run before it ends by itself. */
  maxDurationDays: number;
  /** Seconds before the same viewer can be counted (and charged) again for one campaign. */
  repeatViewCooldownSeconds: number;
  /** Most charged views of one campaign per viewer per day. */
  maxChargedViewsPerViewerPerDay: number;
  updatedAt?: string | null;
  updatedBy?: string | null;
};

export const DEFAULT_AD_PRICES: AdPriceConfig = {
  defaultPrice: { currency: "USD", bannerCpmMinor: 100, videoCpmMinor: 400, enabled: true },
  countries: {
    NG: { currency: "NGN", bannerCpmMinor: 100_000, videoCpmMinor: 300_000, enabled: true },
    GH: { currency: "GHS", bannerCpmMinor: 1_500, videoCpmMinor: 4_500, enabled: true },
    KE: { currency: "KES", bannerCpmMinor: 15_000, videoCpmMinor: 45_000, enabled: true },
    ZA: { currency: "ZAR", bannerCpmMinor: 2_500, videoCpmMinor: 7_500, enabled: true },
    US: { currency: "USD", bannerCpmMinor: 300, videoCpmMinor: 1_200, enabled: true },
    GB: { currency: "GBP", bannerCpmMinor: 250, videoCpmMinor: 1_000, enabled: true },
    CA: { currency: "CAD", bannerCpmMinor: 350, videoCpmMinor: 1_400, enabled: true },
  },
  minViews: 1_000,
  minDepositUsdCents: 100,
  maxDurationDays: 90,
  repeatViewCooldownSeconds: 30 * 60,
  maxChargedViewsPerViewerPerDay: 5,
};

export type PlacementSlot = "home_banner" | "web_banner" | "app_banner" | "interstitial";
export type PlacementAnchor = "top" | "middle" | "bottom";
export type PlacementSetting = {
  enabled: boolean;
  anchor: PlacementAnchor;
  size: "compact" | "standard" | "large";
  rotateSeconds: number;
  showSponsoredLabel: boolean;
  maxAdsInRotation: number;
  /** Pop-up only: minutes between two pop-ups for one viewer. */
  frequencyMinutes: number;
  /** Pop-up only: seconds before the viewer can close it. */
  closeAfterSeconds: number;
};
export type PlacementConfig = Record<PlacementSlot, PlacementSetting>;

export const PLACEMENT_SLOTS: PlacementSlot[] = [
  "home_banner",
  "web_banner",
  "app_banner",
  "interstitial",
];
export const BANNER_SLOTS: PlacementSlot[] = ["home_banner", "web_banner", "app_banner"];
export const PLACEMENT_LABELS: Record<PlacementSlot, string> = {
  home_banner: "Website home page banner",
  web_banner: "Website movies, series & live TV banner",
  app_banner: "Android app home banner",
  interstitial: "Pop-up in the middle of the screen (website and app)",
};

const basePlacement = {
  enabled: true,
  showSponsoredLabel: true,
  maxAdsInRotation: 8,
  frequencyMinutes: 10,
  closeAfterSeconds: 5,
};
export const DEFAULT_PLACEMENTS: PlacementConfig = {
  home_banner: { ...basePlacement, anchor: "middle", size: "standard", rotateSeconds: 4 },
  web_banner: { ...basePlacement, anchor: "top", size: "compact", rotateSeconds: 4 },
  app_banner: { ...basePlacement, anchor: "top", size: "standard", rotateSeconds: 4 },
  interstitial: {
    ...basePlacement,
    anchor: "middle",
    size: "large",
    rotateSeconds: 15,
    maxAdsInRotation: 1,
  },
};

/** Categories advertisers can pick. Blocked categories in ads-policy are never offered. */
export const ADVERTISER_CATEGORIES = [
  "business",
  "education",
  "entertainment",
  "events",
  "fashion",
  "food",
  "health",
  "music",
  "real_estate",
  "retail",
  "technology",
  "travel",
  "finance",
  "automotive",
  "other",
] as const;

const asNumber = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const asInt = (value: unknown, fallback: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(asNumber(value, fallback))));
const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function readCountryPrice(raw: unknown, fallback: CountryPrice): CountryPrice {
  if (!raw || typeof raw !== "object") return fallback;
  const value = raw as Record<string, unknown>;
  const currency =
    typeof value["currency"] === "string" && /^[A-Z]{3}$/.test(value["currency"])
      ? value["currency"]
      : fallback.currency;
  return {
    currency,
    bannerCpmMinor: asInt(value["bannerCpmMinor"], fallback.bannerCpmMinor, 0, 1_000_000_000),
    videoCpmMinor: asInt(value["videoCpmMinor"], fallback.videoCpmMinor, 0, 1_000_000_000),
    enabled: typeof value["enabled"] === "boolean" ? value["enabled"] : true,
  };
}

export function readPriceConfig(raw: Record<string, unknown> | null): AdPriceConfig {
  if (!raw) return { ...DEFAULT_AD_PRICES, countries: { ...DEFAULT_AD_PRICES.countries } };
  const countries: Record<string, CountryPrice> = {};
  const rawCountries = raw["countries"];
  if (rawCountries && typeof rawCountries === "object") {
    for (const [code, value] of Object.entries(rawCountries as Record<string, unknown>)) {
      const country = normalizeCountryCode(code);
      if (country) countries[country] = readCountryPrice(value, DEFAULT_AD_PRICES.defaultPrice);
    }
  }
  return {
    defaultPrice: readCountryPrice(raw["defaultPrice"], DEFAULT_AD_PRICES.defaultPrice),
    countries,
    minViews: asInt(raw["minViews"], DEFAULT_AD_PRICES.minViews, 100, 100_000_000),
    minDepositUsdCents: asInt(
      raw["minDepositUsdCents"],
      DEFAULT_AD_PRICES.minDepositUsdCents,
      1,
      10_000_000,
    ),
    maxDurationDays: asInt(raw["maxDurationDays"], DEFAULT_AD_PRICES.maxDurationDays, 1, 365),
    repeatViewCooldownSeconds: asInt(
      raw["repeatViewCooldownSeconds"],
      DEFAULT_AD_PRICES.repeatViewCooldownSeconds,
      0,
      7 * 86_400,
    ),
    maxChargedViewsPerViewerPerDay: asInt(
      raw["maxChargedViewsPerViewerPerDay"],
      DEFAULT_AD_PRICES.maxChargedViewsPerViewerPerDay,
      1,
      100,
    ),
    updatedAt: typeof raw["updatedAt"] === "string" ? raw["updatedAt"] : null,
    updatedBy: typeof raw["updatedBy"] === "string" ? raw["updatedBy"] : null,
  };
}

export function readPlacementConfig(raw: Record<string, unknown> | null): PlacementConfig {
  const result = {} as PlacementConfig;
  for (const slot of PLACEMENT_SLOTS) {
    const fallback = DEFAULT_PLACEMENTS[slot];
    const value = (raw?.[slot] ?? {}) as Record<string, unknown>;
    const anchor = value["anchor"];
    const size = value["size"];
    result[slot] = {
      enabled: typeof value["enabled"] === "boolean" ? value["enabled"] : fallback.enabled,
      anchor:
        anchor === "top" || anchor === "middle" || anchor === "bottom" ? anchor : fallback.anchor,
      size: size === "compact" || size === "standard" || size === "large" ? size : fallback.size,
      rotateSeconds: asInt(value["rotateSeconds"], fallback.rotateSeconds, 3, 60),
      showSponsoredLabel:
        typeof value["showSponsoredLabel"] === "boolean"
          ? value["showSponsoredLabel"]
          : fallback.showSponsoredLabel,
      maxAdsInRotation: asInt(value["maxAdsInRotation"], fallback.maxAdsInRotation, 1, 20),
      frequencyMinutes: asInt(value["frequencyMinutes"], fallback.frequencyMinutes, 1, 1_440),
      closeAfterSeconds: asInt(value["closeAfterSeconds"], fallback.closeAfterSeconds, 0, 30),
    };
  }
  return result;
}

export function priceForCountry(config: AdPriceConfig, country: string): CountryPrice {
  return config.countries[country] ?? config.defaultPrice;
}

/** False when the Zillionaire switched ads off for this country. */
export function isCountryOpenForAds(config: AdPriceConfig, country: string): boolean {
  if (!country) return false;
  return priceForCountry(config, country).enabled !== false;
}

export const cpmFor = (price: CountryPrice, format: AdFormat) =>
  format === "video" ? price.videoCpmMinor : price.bannerCpmMinor;

/** Converts an amount in minor units from one currency to another using USD-based rates. */
export function convertMinor(
  amountMinor: number,
  fromCurrency: string,
  toCurrency: string,
  ratesPerUsd: Record<string, number>,
): number {
  if (fromCurrency === toCurrency) return amountMinor;
  const fromRate = ratesPerUsd[fromCurrency];
  const toRate = ratesPerUsd[toCurrency];
  if (!fromRate || !toRate) {
    throw new ApiError(
      503,
      "AD_FX_UNAVAILABLE",
      `An exchange rate between ${fromCurrency} and ${toCurrency} is not available right now. Try again shortly.`,
    );
  }
  const major = amountMinor / 10 ** minorUnitDigits(fromCurrency);
  return (major / fromRate) * toRate * 10 ** minorUnitDigits(toCurrency);
}

/** Converts a CPM in one currency into a per-view price in micro-minor units of another. */
export function perViewMicro(
  cpmMinor: number,
  fromCurrency: string,
  toCurrency: string,
  ratesPerUsd: Record<string, number>,
): number {
  if (cpmMinor <= 0) return 0;
  if (fromCurrency === toCurrency) return Math.ceil((cpmMinor * MICRO) / 1000);
  return Math.ceil((convertMinor(cpmMinor, fromCurrency, toCurrency, ratesPerUsd) * MICRO) / 1000);
}

/** Smallest deposit in the account's own currency: the configured US amount, rounded up to a whole unit. */
export function minDepositMinor(
  config: AdPriceConfig,
  currency: string,
  ratesPerUsd: Record<string, number>,
): number {
  const digits = minorUnitDigits(currency);
  const exact = convertMinor(config.minDepositUsdCents, "USD", currency, ratesPerUsd);
  const unit = 10 ** digits;
  return Math.max(unit, Math.ceil(exact / unit) * unit);
}

export type LockedPrices = {
  walletCurrency: string;
  /** Per-view price per country, micro-minor units of the ads-account currency. */
  perCountryMicro: Record<string, number>;
  /** Used for any country not listed, when the campaign targets every country. */
  defaultMicro: number;
};

export async function ratesFor(
  fs: Firestore | null,
  currencies: string[],
): Promise<Record<string, number>> {
  const unique = [...new Set(currencies)];
  if (unique.length <= 1 || !fs) return {};
  return usdRates(fs, unique);
}

export async function lockCampaignPrices(
  fs: Firestore | null,
  config: AdPriceConfig,
  format: AdFormat,
  targetCountries: string[],
  walletCurrency: string,
  ratesOverride?: Record<string, number>,
): Promise<LockedPrices> {
  const priced = targetCountries.length > 0 ? targetCountries : Object.keys(config.countries);
  const needed = new Set<string>([walletCurrency, config.defaultPrice.currency]);
  for (const country of priced) needed.add(priceForCountry(config, country).currency);
  const rates = ratesOverride ?? (await ratesFor(fs, [...needed]));
  const perCountryMicro: Record<string, number> = {};
  for (const country of priced) {
    const price = priceForCountry(config, country);
    if (!price.enabled) continue;
    perCountryMicro[country] = perViewMicro(
      cpmFor(price, format),
      price.currency,
      walletCurrency,
      rates,
    );
  }
  const defaultMicro =
    targetCountries.length > 0 || !config.defaultPrice.enabled
      ? 0
      : perViewMicro(
          cpmFor(config.defaultPrice, format),
          config.defaultPrice.currency,
          walletCurrency,
          rates,
        );
  return { walletCurrency, perCountryMicro, defaultMicro };
}

export function budgetHoldMinor(locked: LockedPrices, views: number): number {
  const highest = Math.max(locked.defaultMicro, ...Object.values(locked.perCountryMicro), 0);
  return Math.ceil((highest * views) / MICRO);
}

export function viewPriceMicro(campaign: Record<string, unknown>, country: string): number | null {
  const locked = campaign["lockedPrices"] as Partial<LockedPrices> | undefined;
  if (!locked || typeof locked !== "object") return null;
  if (asStrings(campaign["pausedCountries"]).includes(country)) return null;
  const map = (locked.perCountryMicro ?? {}) as Record<string, number>;
  if (typeof map[country] === "number") return map[country];
  const targets = campaign["territoryCodes"];
  if (Array.isArray(targets) && targets.length > 0) return null;
  return typeof locked.defaultMicro === "number" && locked.defaultMicro > 0
    ? locked.defaultMicro
    : null;
}

export function refundableMinor(campaign: Record<string, unknown>): number {
  const held = asNumber(campaign["budgetHeldMinor"], 0);
  const spentMicro = asNumber(campaign["spentMicro"], 0);
  const refunded = asNumber(campaign["refundedMinor"], 0);
  return Math.max(0, held - Math.ceil(spentMicro / MICRO) - refunded);
}

const PRIVATE_HOST =
  /^(localhost|0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|metadata\.google\.internal)/i;

export function isUrlSafe(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !!url.hostname &&
      url.hostname.includes(".") &&
      !url.username &&
      !url.password &&
      !PRIVATE_HOST.test(url.hostname)
    );
  } catch {
    return false;
  }
}

/** True when the campaign may be shown right now (ignoring country and viewer rules). */
export function isCampaignLive(campaign: Record<string, unknown>, now = Date.now()): boolean {
  if (campaign["selfServe"] !== true || campaign["status"] !== "ACTIVE") return false;
  const endsAt = typeof campaign["endsAt"] === "string" ? Date.parse(campaign["endsAt"]) : NaN;
  return !(Number.isFinite(endsAt) && endsAt <= now);
}

export function isExpired(campaign: Record<string, unknown>, now = Date.now()): boolean {
  const endsAt = typeof campaign["endsAt"] === "string" ? Date.parse(campaign["endsAt"]) : NaN;
  return Number.isFinite(endsAt) && endsAt <= now;
}

export function audienceAllows(campaign: Record<string, unknown>, signedIn: boolean): boolean {
  const audience = campaign["audience"];
  if (audience === "signed_in") return signedIn;
  if (audience === "signed_out") return !signedIn;
  return true;
}

export function publicCampaignView(campaign: Record<string, unknown> & { __id: string }) {
  const pick = <T>(key: string, fallback: T): T => (campaign[key] as T) ?? fallback;
  return {
    id: campaign.__id,
    title: pick("title", ""),
    advertiserName: pick("advertiserName", ""),
    format: pick("format", "banner"),
    category: pick("category", ""),
    /** The rating in force ("all" or "18"), and the one the uploader picked. */
    ageRating: campaign["adultOnly"] === true ? "18" : readAdRating(campaign["ageRating"]),
    advertiserAgeRating: readAdRating(campaign["advertiserAgeRating"] ?? campaign["ageRating"]),
    ageRatingReviewedAt: pick<string | null>("ageRatingReviewedAt", null),
    creativeUrl: pick("creativeUrl", ""),
    videoUrl: pick<string | null>("videoUrl", null),
    promoStyle:
      campaign["format"] === "promo"
        ? campaign["promoStyle"] === "video"
          ? "video"
          : "banner"
        : null,
    clickUrl: pick("clickUrl", ""),
    privacyPolicyUrl: pick("privacyPolicyUrl", ""),
    termsUrl: pick("termsUrl", ""),
    arconCertificateUrl: pick<string | null>("arconCertificateUrl", null),
    arconCertificateNumber: pick<string | null>("arconCertificateNumber", null),
    assetId: pick<string | null>("assetId", null),
    placements: pick<string[]>("placements", []),
    platforms: pick<string[]>("platforms", []),
    territoryCodes: pick<string[]>("territoryCodes", []),
    excludedTerritoryCodes:
      campaign["format"] === "promo" ? [] : pick<string[]>("excludedTerritoryCodes", []),
    paidTerritoryCodes: pick<string[]>("paidTerritoryCodes", pick<string[]>("territoryCodes", [])),
    pausedCountries: pick<string[]>("pausedCountries", []),
    audience: pick<AdAudience>("audience", "everyone"),
    status: pick("status", "PENDING_REVIEW"),
    reviewNote: pick<string | null>("reviewNote", null),
    viewsTarget: pick("viewsTarget", 0),
    chargedViews: pick("chargedViews", 0),
    impressions: pick("impressions", 0),
    clicks: pick("clicks", 0),
    viewsByCountry: pick<Record<string, number>>("viewsByCountry", {}),
    clicksByCountry: pick<Record<string, number>>("clicksByCountry", {}),
    spentByCountryMicro: pick<Record<string, number>>("spentByCountryMicro", {}),
    currency: pick("currency", "NGN"),
    budgetHeldMinor: pick("budgetHeldMinor", 0),
    budgetRequiredMinor: pick("budgetRequiredMinor", pick("budgetHeldMinor", 0)),
    spentMinor: Math.ceil(asNumber(campaign["spentMicro"], 0) / MICRO),
    refundedMinor: pick("refundedMinor", 0),
    lockedPrices: pick<LockedPrices | null>("lockedPrices", null),
    advertiserUid: pick("advertiserUid", ""),
    advertiserEmail: pick<string | null>("advertiserEmail", null),
    endsAt: pick<string | null>("endsAt", null),
    durationDays: pick<number>("durationDays", 30),
    createdAt: pick<string | null>("createdAt", null),
    submittedAt: pick<string | null>("submittedAt", null),
    approvedAt: pick<string | null>("approvedAt", null),
    stoppedAt: pick<string | null>("stoppedAt", null),
    closedAt: pick<string | null>("closedAt", null),
    lastViewAt: pick<string | null>("lastViewAt", null),
  };
}

function ledgerWrite(
  fs: Firestore,
  id: string,
  entry: {
    uid: string;
    kind: string;
    description: string;
    amountMinor: number;
    currency: unknown;
    campaignId?: string;
    reference?: string;
  },
): FirestoreWrite {
  return {
    update: {
      name: fs.docName(`${AD_LEDGER}/${id}`),
      fields: encodeFields({
        ...entry,
        currency: entry.currency ?? null,
        createdAt: new Date().toISOString(),
      }),
    },
    currentDocument: { exists: false },
  };
}

function refundWrites(
  fs: Firestore,
  campaignId: string,
  campaign: Record<string, unknown>,
  refund: number,
): FirestoreWrite[] {
  if (refund <= 0) return [];
  const uid = String(campaign["advertiserUid"]);
  return [
    {
      transform: {
        document: fs.docName(`${AD_ACCOUNTS}/${uid}`),
        fieldTransforms: [
          { fieldPath: "balanceMinor", increment: { integerValue: String(refund) } },
        ],
      },
    },
    ledgerWrite(fs, `refund_${campaignId}_${Date.now()}`, {
      uid,
      kind: "refund",
      description: `Unused budget returned — ${String(campaign["title"] ?? "ad")}`,
      amountMinor: refund,
      currency: campaign["currency"],
      campaignId,
    }),
  ];
}

/**
 * Reserves a campaign's budget from the ads account and sends it for approval.
 * Throws INSUFFICIENT_FUNDS when the balance is too low.
 */
export async function reserveCampaignBudget(
  fs: Firestore,
  campaignId: string,
  uid: string,
): Promise<{ heldMinor: number; balanceMinor: number }> {
  const campaignPath = `adCampaigns/${campaignId}`;
  const accountPath = `${AD_ACCOUNTS}/${uid}`;
  return fs.transact([campaignPath, accountPath], async ([campaign, account]) => {
    if (!campaign || campaign["selfServe"] !== true || campaign["advertiserUid"] !== uid) {
      throw new ApiError(404, "AD_NOT_FOUND", "This ad was not found.");
    }
    if (campaign["status"] !== "AWAITING_FUNDS") {
      throw new ApiError(409, "AD_STATUS_CONFLICT", "This ad has already been sent for approval.");
    }
    if (!account) throw new ApiError(409, "AD_ACCOUNT_MISSING", "Your ads account was not found.");
    if (account["status"] === "SUSPENDED" || account["status"] === "REJECTED") {
      throw new ApiError(
        403,
        "AD_ACCOUNT_BLOCKED",
        "Your ads account cannot place ads. Contact BQ SQWAD support.",
      );
    }
    if (campaign["format"] !== "promo" && account["status"] !== "VERIFIED") {
      throw new ApiError(
        403,
        "AD_ACCOUNT_NOT_APPROVED",
        "Your ads account must be approved by BQ SQWAD before you can send ads for approval.",
      );
    }
    if (account["currency"] !== campaign["currency"]) {
      throw new ApiError(
        409,
        "AD_CURRENCY_CHANGED",
        "Your ads account currency changed. Create the ad again.",
      );
    }
    const need = asNumber(campaign["budgetRequiredMinor"], 0);
    const balance = asNumber(account["balanceMinor"], 0);
    if (need <= 0) throw new ApiError(400, "AD_PRICE_MISSING", "This ad has no budget.");
    if (balance < need) {
      throw new ApiError(
        402,
        "INSUFFICIENT_FUNDS",
        "Your ads account balance is too low for this ad. Deposit money into your ads account and try again.",
      );
    }
    const now = new Date().toISOString();
    return {
      result: { heldMinor: need, balanceMinor: balance - need },
      writes: [
        {
          update: {
            name: fs.docName(campaignPath),
            fields: encodeFields({
              status: "PENDING_REVIEW",
              budgetHeldMinor: need,
              submittedAt: now,
              updatedAt: now,
            }),
          },
          updateMask: { fieldPaths: ["status", "budgetHeldMinor", "submittedAt", "updatedAt"] },
        },
        {
          update: {
            name: fs.docName(accountPath),
            fields: encodeFields({ balanceMinor: balance - need, updatedAt: now }),
          },
          updateMask: { fieldPaths: ["balanceMinor", "updatedAt"] },
        },
        ledgerWrite(fs, `hold_${campaignId}`, {
          uid,
          kind: "hold",
          description: `Budget reserved — ${String(campaign["title"] ?? "ad")}`,
          amountMinor: -need,
          currency: campaign["currency"],
          campaignId,
        }),
      ],
    };
  });
}

/** Closes a campaign and moves the unspent part of its reservation back to the ads account. */
export async function closeCampaignWithRefund(
  fs: Firestore,
  campaignId: string,
  nextStatus: "STOPPED" | "REJECTED" | "COMPLETED",
  actor: { uid: string; note?: string | null },
  allowedFrom: SelfServeStatus[],
): Promise<{ refundedMinor: number; status: string }> {
  const campaignPath = `adCampaigns/${campaignId}`;
  return fs.transact([campaignPath], async ([campaign]) => {
    if (!campaign || campaign["selfServe"] !== true) {
      throw new ApiError(404, "AD_NOT_FOUND", "This campaign was not found.");
    }
    const status = String(campaign["status"]) as SelfServeStatus;
    if (!allowedFrom.includes(status)) {
      throw new ApiError(
        409,
        "AD_STATUS_CONFLICT",
        `This campaign is already ${status.toLowerCase().replace("_", " ")}.`,
      );
    }
    const refund = refundableMinor(campaign);
    const now = new Date().toISOString();
    const fields: Record<string, unknown> = {
      status: nextStatus,
      refundedMinor: asNumber(campaign["refundedMinor"], 0) + refund,
      closedAt: now,
      updatedAt: now,
    };
    if (nextStatus === "STOPPED") {
      fields["stoppedAt"] = now;
      fields["stoppedBy"] = actor.uid;
    }
    if (nextStatus === "COMPLETED") fields["completedAt"] = now;
    if (actor.note) fields["reviewNote"] = actor.note;
    return {
      result: { refundedMinor: refund, status: nextStatus },
      writes: [
        {
          update: { name: fs.docName(campaignPath), fields: encodeFields(fields) },
          updateMask: { fieldPaths: Object.keys(fields) },
        },
        ...refundWrites(fs, campaignId, campaign, refund),
      ],
    };
  });
}

export type ChargeOutcome =
  { charged: true; costMicro: number; completed: boolean } | { charged: false; reason: string };

/**
 * Counts one view of a self-serve campaign and charges the locked country price.
 * `viewerKey` is the signed-in uid, or a private hash for signed-out viewers.
 * Repeat views inside the cooldown and views over the daily per-viewer cap are
 * recorded as impressions but are not charged.
 */
export async function recordSelfServeView(
  fs: Firestore,
  input: {
    campaignId: string;
    viewerKey: string;
    country: string;
    prices: AdPriceConfig;
    now?: Date;
  },
): Promise<ChargeOutcome> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const day = nowIso.slice(0, 10);
  const campaignPath = `adCampaigns/${input.campaignId}`;
  const capPath = `adViewCaps/${input.campaignId}_${input.viewerKey}`;
  const outcome = await fs.transact([campaignPath, capPath], async ([campaign, cap]) => {
    if (!campaign || campaign["selfServe"] !== true || campaign["status"] !== "ACTIVE") {
      return { result: { charged: false, reason: "inactive" } as ChargeOutcome, writes: [] };
    }
    if (isExpired(campaign, now.getTime())) {
      return { result: { charged: false, reason: "expired" } as ChargeOutcome, writes: [] };
    }
    const impressions = asNumber(campaign["impressions"], 0) + 1;
    const baseFields: Record<string, unknown> = { impressions, lastImpressionAt: nowIso };
    const mask = ["impressions", "lastImpressionAt"];
    const campaignWrite = (fields: Record<string, unknown>, paths: string[]): FirestoreWrite => ({
      update: { name: fs.docName(campaignPath), fields: encodeFields(fields) },
      updateMask: { fieldPaths: paths },
    });
    const notCharged = (reason: string) => ({
      result: { charged: false, reason } as ChargeOutcome,
      writes: [campaignWrite(baseFields, mask)],
    });
    if (campaign["advertiserUid"] === input.viewerKey) return notCharged("own_ad");
    if (!isCountryOpenForAds(input.prices, input.country)) return notCharged("country_closed");
    const lastAt =
      typeof cap?.["lastChargedAt"] === "string" ? Date.parse(cap["lastChargedAt"]) : 0;
    const capDay = cap?.["day"] === day ? asNumber(cap?.["count"], 0) : 0;
    if (lastAt && now.getTime() - lastAt < input.prices.repeatViewCooldownSeconds * 1000) {
      return notCharged("repeat_view");
    }
    if (capDay >= input.prices.maxChargedViewsPerViewerPerDay) return notCharged("daily_cap");
    const cost = viewPriceMicro(campaign, input.country);
    if (cost === null) return notCharged("country_not_targeted");
    const held = asNumber(campaign["budgetHeldMinor"], 0) * MICRO;
    const spent = asNumber(campaign["spentMicro"], 0);
    if (spent + cost > held) {
      return {
        result: { charged: false, reason: "budget_exhausted" } as ChargeOutcome,
        writes: [
          campaignWrite({ ...baseFields, status: "COMPLETED", completedAt: nowIso }, [
            ...mask,
            "status",
            "completedAt",
          ]),
        ],
      };
    }
    const code = input.country || "ZZ";
    const chargedViews = asNumber(campaign["chargedViews"], 0) + 1;
    const viewsByCountry = { ...((campaign["viewsByCountry"] as Record<string, number>) ?? {}) };
    viewsByCountry[code] = (viewsByCountry[code] ?? 0) + 1;
    const spentByCountryMicro = {
      ...((campaign["spentByCountryMicro"] as Record<string, number>) ?? {}),
    };
    spentByCountryMicro[code] = (spentByCountryMicro[code] ?? 0) + cost;
    const target = asNumber(campaign["viewsTarget"], 0);
    const completed = chargedViews >= target || spent + cost * 2 > held;
    return {
      result: { charged: true, costMicro: cost, completed } as ChargeOutcome,
      writes: [
        campaignWrite(
          {
            ...baseFields,
            chargedViews,
            spentMicro: spent + cost,
            viewsByCountry,
            spentByCountryMicro,
            lastViewAt: nowIso,
            ...(completed ? { status: "COMPLETED", completedAt: nowIso } : {}),
          },
          [
            ...mask,
            "chargedViews",
            "spentMicro",
            "viewsByCountry",
            "spentByCountryMicro",
            "lastViewAt",
            ...(completed ? ["status", "completedAt"] : []),
          ],
        ),
        {
          update: {
            name: fs.docName(capPath),
            fields: encodeFields({
              campaignId: input.campaignId,
              viewer: input.viewerKey,
              day,
              count: capDay + 1,
              lastChargedAt: nowIso,
            }),
          },
        },
      ],
    };
  });
  if (
    (outcome.charged && outcome.completed) ||
    (!outcome.charged && outcome.reason === "budget_exhausted")
  ) {
    // The campaign reached its views: it disappears and whatever is left comes back.
    await refundClosedCampaign(fs, input.campaignId).catch(() => undefined);
  }
  return outcome;
}

/** Ends a campaign whose end date passed and returns the unspent budget. */
export async function expireCampaign(fs: Firestore, campaignId: string) {
  await closeCampaignWithRefund(
    fs,
    campaignId,
    "COMPLETED",
    { uid: "system", note: "Ended on its end date." },
    ["ACTIVE", "PAUSED"],
  ).catch(() => undefined);
}

/** Returns any unspent budget of a campaign that already finished. Safe to call twice. */
export async function refundClosedCampaign(fs: Firestore, campaignId: string) {
  const campaignPath = `adCampaigns/${campaignId}`;
  await fs.transact([campaignPath], async ([campaign]) => {
    if (!campaign || campaign["status"] !== "COMPLETED") return { result: null, writes: [] };
    const refund = refundableMinor(campaign);
    if (refund <= 0) return { result: null, writes: [] };
    return {
      result: null,
      writes: [
        {
          update: {
            name: fs.docName(campaignPath),
            fields: encodeFields({
              refundedMinor: asNumber(campaign["refundedMinor"], 0) + refund,
            }),
          },
          updateMask: { fieldPaths: ["refundedMinor"] },
        },
        ...refundWrites(fs, campaignId, campaign, refund),
      ],
    };
  });
}

/** Records a tap on a self-serve ad (taps are free; they are reported to the advertiser). */
export async function recordSelfServeClick(fs: Firestore, campaignId: string, country: string) {
  const campaignPath = `adCampaigns/${campaignId}`;
  await fs.transact([campaignPath], async ([campaign]) => {
    if (!campaign || campaign["selfServe"] !== true) return { result: null, writes: [] };
    const clicksByCountry = { ...((campaign["clicksByCountry"] as Record<string, number>) ?? {}) };
    clicksByCountry[country || "ZZ"] = (clicksByCountry[country || "ZZ"] ?? 0) + 1;
    return {
      result: null,
      writes: [
        {
          update: {
            name: fs.docName(campaignPath),
            fields: encodeFields({ clicks: asNumber(campaign["clicks"], 0) + 1, clicksByCountry }),
          },
          updateMask: { fieldPaths: ["clicks", "clicksByCountry"] },
        },
      ],
    };
  });
}
