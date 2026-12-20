/**
 * BQ SQWAD Ads — self-serve advertiser campaigns.
 *
 * Money rules:
 * - Advertisers pay from their BQ SQWAD wallet. When a campaign is submitted, the
 *   full budget (views x highest per-view price among its countries) is held.
 * - Every counted view is charged at the locked price for the viewer's country,
 *   tracked in micro-minor units (1/1,000,000 of a kobo/cent) so tiny per-view
 *   prices never round away.
 * - Stopping, rejecting or completing a campaign refunds the unspent part of the
 *   hold straight back to the wallet. A stopped campaign never charges again.
 */
import { ApiError, encodeFields, type Firestore, type FirestoreWrite } from "@/lib/server/firebase-admin";
import { minorUnitDigits, normalizeCountryCode } from "@/lib/server/currency";
import { usdRates } from "@/lib/server/residency";

export const MICRO = 1_000_000;
export const AD_PRICES_DOC = "config/adCountryPrices";
export const AD_PLACEMENTS_DOC = "config/adPlacements";
export const NIGERIA = "NG";

export type AdFormat = "banner" | "video";
export type SelfServeStatus = "PENDING_REVIEW" | "ACTIVE" | "PAUSED" | "STOPPED" | "REJECTED" | "COMPLETED";

export type CountryPrice = {
  currency: string;
  /** Price for 1,000 counted banner views, in minor units of `currency`. */
  bannerCpmMinor: number;
  /** Price for 1,000 counted video views, in minor units of `currency`. */
  videoCpmMinor: number;
};

export type AdPriceConfig = {
  defaultPrice: CountryPrice;
  countries: Record<string, CountryPrice>;
  minViews: number;
  /** Seconds before the same viewer can be counted (and charged) again for one campaign. */
  repeatViewCooldownSeconds: number;
  /** Most charged views of one campaign per viewer per day. */
  maxChargedViewsPerViewerPerDay: number;
  updatedAt?: string | null;
  updatedBy?: string | null;
};

export const DEFAULT_AD_PRICES: AdPriceConfig = {
  defaultPrice: { currency: "USD", bannerCpmMinor: 100, videoCpmMinor: 400 },
  countries: {
    NG: { currency: "NGN", bannerCpmMinor: 100_000, videoCpmMinor: 300_000 },
    GH: { currency: "GHS", bannerCpmMinor: 1_500, videoCpmMinor: 4_500 },
    KE: { currency: "KES", bannerCpmMinor: 15_000, videoCpmMinor: 45_000 },
    ZA: { currency: "ZAR", bannerCpmMinor: 2_500, videoCpmMinor: 7_500 },
    US: { currency: "USD", bannerCpmMinor: 300, videoCpmMinor: 1_200 },
    GB: { currency: "GBP", bannerCpmMinor: 250, videoCpmMinor: 1_000 },
    CA: { currency: "CAD", bannerCpmMinor: 350, videoCpmMinor: 1_400 },
  },
  minViews: 1_000,
  repeatViewCooldownSeconds: 30 * 60,
  maxChargedViewsPerViewerPerDay: 5,
};

export type PlacementSlot = "home_banner" | "web_banner";
export type PlacementAnchor = "top" | "middle" | "bottom";
export type PlacementSetting = {
  enabled: boolean;
  anchor: PlacementAnchor;
  size: "compact" | "standard" | "large";
  rotateSeconds: number;
  showSponsoredLabel: boolean;
  maxAdsInRotation: number;
};
export type PlacementConfig = Record<PlacementSlot, PlacementSetting>;

export const PLACEMENT_SLOTS: PlacementSlot[] = ["home_banner", "web_banner"];
export const PLACEMENT_LABELS: Record<PlacementSlot, string> = {
  home_banner: "Home page banner",
  web_banner: "Movies, series & live TV pages banner",
};

export const DEFAULT_PLACEMENTS: PlacementConfig = {
  home_banner: {
    enabled: true,
    anchor: "middle",
    size: "standard",
    rotateSeconds: 7,
    showSponsoredLabel: true,
    maxAdsInRotation: 8,
  },
  web_banner: {
    enabled: true,
    anchor: "top",
    size: "compact",
    rotateSeconds: 8,
    showSponsoredLabel: true,
    maxAdsInRotation: 8,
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
      anchor: anchor === "top" || anchor === "middle" || anchor === "bottom" ? anchor : fallback.anchor,
      size: size === "compact" || size === "standard" || size === "large" ? size : fallback.size,
      rotateSeconds: asInt(value["rotateSeconds"], fallback.rotateSeconds, 3, 60),
      showSponsoredLabel:
        typeof value["showSponsoredLabel"] === "boolean"
          ? value["showSponsoredLabel"]
          : fallback.showSponsoredLabel,
      maxAdsInRotation: asInt(value["maxAdsInRotation"], fallback.maxAdsInRotation, 1, 20),
    };
  }
  return result;
}

export function priceForCountry(config: AdPriceConfig, country: string): CountryPrice {
  return config.countries[country] ?? config.defaultPrice;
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
  const fromRate = ratesPerUsd[fromCurrency];
  const toRate = ratesPerUsd[toCurrency];
  if (!fromRate || !toRate) {
    throw new ApiError(
      503,
      "AD_FX_UNAVAILABLE",
      `An exchange rate between ${fromCurrency} and ${toCurrency} is not available right now. Try again shortly.`,
    );
  }
  const major = cpmMinor / 10 ** minorUnitDigits(fromCurrency);
  const convertedMinor = (major / fromRate) * toRate * 10 ** minorUnitDigits(toCurrency);
  return Math.ceil((convertedMinor * MICRO) / 1000);
}

export type LockedPrices = {
  walletCurrency: string;
  /** Per-view price per country, micro-minor units of the wallet currency. */
  perCountryMicro: Record<string, number>;
  /** Used for any country not listed, when the campaign targets every country. */
  defaultMicro: number;
};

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
  const needsFx = [...needed].some((currency) => currency !== walletCurrency);
  const rates = ratesOverride ?? (needsFx && fs ? await usdRates(fs, [...needed]) : {});
  const pick = (price: CountryPrice) => (format === "video" ? price.videoCpmMinor : price.bannerCpmMinor);
  const perCountryMicro: Record<string, number> = {};
  for (const country of priced) {
    const price = priceForCountry(config, country);
    perCountryMicro[country] = perViewMicro(pick(price), price.currency, walletCurrency, rates);
  }
  const defaultMicro =
    targetCountries.length > 0
      ? 0
      : perViewMicro(pick(config.defaultPrice), config.defaultPrice.currency, walletCurrency, rates);
  return { walletCurrency, perCountryMicro, defaultMicro };
}

export function budgetHoldMinor(locked: LockedPrices, views: number): number {
  const highest = Math.max(locked.defaultMicro, ...Object.values(locked.perCountryMicro), 0);
  return Math.ceil((highest * views) / MICRO);
}

export function viewPriceMicro(campaign: Record<string, unknown>, country: string): number | null {
  const locked = campaign["lockedPrices"] as Partial<LockedPrices> | undefined;
  if (!locked || typeof locked !== "object") return null;
  const map = (locked.perCountryMicro ?? {}) as Record<string, number>;
  if (typeof map[country] === "number") return map[country];
  const targets = campaign["territoryCodes"];
  if (Array.isArray(targets) && targets.length > 0) return null;
  return typeof locked.defaultMicro === "number" ? locked.defaultMicro : null;
}

export function refundableMinor(campaign: Record<string, unknown>): number {
  const held = asNumber(campaign["budgetHeldMinor"], 0);
  const spentMicro = asNumber(campaign["spentMicro"], 0);
  const refunded = asNumber(campaign["refundedMinor"], 0);
  return Math.max(0, held - Math.ceil(spentMicro / MICRO) - refunded);
}

export function isUrlSafe(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !!url.hostname && !/^(localhost|127\.|10\.|192\.168\.)/.test(url.hostname);
  } catch {
    return false;
  }
}

export function publicCampaignView(campaign: Record<string, unknown> & { __id: string }) {
  const pick = <T,>(key: string, fallback: T): T => (campaign[key] as T) ?? fallback;
  return {
    id: campaign.__id,
    title: pick("title", ""),
    advertiserName: pick("advertiserName", ""),
    format: pick("format", "banner"),
    category: pick("category", ""),
    creativeUrl: pick("creativeUrl", ""),
    videoUrl: pick<string | null>("videoUrl", null),
    clickUrl: pick("clickUrl", ""),
    privacyPolicyUrl: pick("privacyPolicyUrl", ""),
    termsUrl: pick("termsUrl", ""),
    arconCertificateUrl: pick<string | null>("arconCertificateUrl", null),
    placements: pick<string[]>("placements", []),
    platforms: pick<string[]>("platforms", []),
    territoryCodes: pick<string[]>("territoryCodes", []),
    excludedTerritoryCodes: pick<string[]>("excludedTerritoryCodes", []),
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
    spentMinor: Math.ceil(asNumber(campaign["spentMicro"], 0) / MICRO),
    refundedMinor: pick("refundedMinor", 0),
    lockedPrices: pick<LockedPrices | null>("lockedPrices", null),
    advertiserUid: pick("advertiserUid", ""),
    advertiserEmail: pick<string | null>("advertiserEmail", null),
    createdAt: pick<string | null>("createdAt", null),
    approvedAt: pick<string | null>("approvedAt", null),
    stoppedAt: pick<string | null>("stoppedAt", null),
    lastViewAt: pick<string | null>("lastViewAt", null),
  };
}

/** Moves the unspent part of a campaign's hold back to the advertiser's wallet. */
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
      throw new ApiError(409, "AD_STATUS_CONFLICT", `This campaign is already ${status.toLowerCase()}.`);
    }
    const uid = String(campaign["advertiserUid"]);
    const refund = refundableMinor(campaign);
    const now = new Date().toISOString();
    const writes: FirestoreWrite[] = [
      {
        update: {
          name: fs.docName(campaignPath),
          fields: encodeFields({
            status: nextStatus,
            refundedMinor: asNumber(campaign["refundedMinor"], 0) + refund,
            closedAt: now,
            ...(nextStatus === "STOPPED" ? { stoppedAt: now, stoppedBy: actor.uid } : {}),
            ...(actor.note ? { reviewNote: actor.note } : {}),
            updatedAt: now,
          }),
        },
        updateMask: {
          fieldPaths: [
            "status",
            "refundedMinor",
            "closedAt",
            "updatedAt",
            ...(nextStatus === "STOPPED" ? ["stoppedAt", "stoppedBy"] : []),
            ...(actor.note ? ["reviewNote"] : []),
          ],
        },
      },
    ];
    if (refund > 0) {
      writes.push(
        {
          transform: {
            document: fs.docName(`wallets/${uid}`),
            fieldTransforms: [{ fieldPath: "balanceMinor", increment: { integerValue: String(refund) } }],
          },
        },
        {
          update: {
            name: fs.docName(`ledger/adrefund_${campaignId}_${Date.now()}`),
            fields: encodeFields({
              uid,
              kind: "ad_budget_refund",
              description: `Unused ad budget returned — ${String(campaign["title"] ?? "campaign")}`,
              amountMinor: refund,
              currency: campaign["currency"] ?? null,
              campaignId,
              createdAt: now,
            }),
          },
          currentDocument: { exists: false },
        },
      );
    }
    return { result: { refundedMinor: refund, status: nextStatus }, writes };
  });
}

export type ChargeOutcome =
  | { charged: true; costMicro: number; completed: boolean }
  | { charged: false; reason: string };

/**
 * Counts one view of a self-serve campaign and charges the locked country price.
 * Repeat views inside the cooldown and views over the daily per-viewer cap are
 * recorded as impressions but are not charged.
 */
export async function recordSelfServeView(
  fs: Firestore,
  input: {
    campaignId: string;
    viewerUid: string;
    country: string;
    prices: AdPriceConfig;
    now?: Date;
  },
): Promise<ChargeOutcome> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const day = nowIso.slice(0, 10);
  const campaignPath = `adCampaigns/${input.campaignId}`;
  const capPath = `adViewCaps/${input.campaignId}_${input.viewerUid}`;
  const outcome = await fs.transact([campaignPath, capPath], async ([campaign, cap]) => {
    if (!campaign || campaign["selfServe"] !== true || campaign["status"] !== "ACTIVE") {
      return { result: { charged: false, reason: "inactive" } as ChargeOutcome, writes: [] };
    }
    const impressions = asNumber(campaign["impressions"], 0) + 1;
    const baseFields: Record<string, unknown> = { impressions, lastImpressionAt: nowIso };
    const mask = ["impressions", "lastImpressionAt"];
    const campaignWrite = (fields: Record<string, unknown>, paths: string[]): FirestoreWrite => ({
      update: { name: fs.docName(campaignPath), fields: encodeFields(fields) },
      updateMask: { fieldPaths: paths },
    });
    if (campaign["advertiserUid"] === input.viewerUid) {
      return {
        result: { charged: false, reason: "own_ad" } as ChargeOutcome,
        writes: [campaignWrite(baseFields, mask)],
      };
    }
    const lastAt = typeof cap?.["lastChargedAt"] === "string" ? Date.parse(cap["lastChargedAt"]) : 0;
    const capDay = cap?.["day"] === day ? asNumber(cap?.["count"], 0) : 0;
    if (lastAt && now.getTime() - lastAt < input.prices.repeatViewCooldownSeconds * 1000) {
      return {
        result: { charged: false, reason: "repeat_view" } as ChargeOutcome,
        writes: [campaignWrite(baseFields, mask)],
      };
    }
    if (capDay >= input.prices.maxChargedViewsPerViewerPerDay) {
      return {
        result: { charged: false, reason: "daily_cap" } as ChargeOutcome,
        writes: [campaignWrite(baseFields, mask)],
      };
    }
    const cost = viewPriceMicro(campaign, input.country);
    if (cost === null) {
      return {
        result: { charged: false, reason: "country_not_targeted" } as ChargeOutcome,
        writes: [campaignWrite(baseFields, mask)],
      };
    }
    const held = asNumber(campaign["budgetHeldMinor"], 0) * MICRO;
    const spent = asNumber(campaign["spentMicro"], 0);
    if (spent + cost > held) {
      return {
        result: { charged: false, reason: "budget_exhausted" } as ChargeOutcome,
        writes: [campaignWrite({ ...baseFields, status: "COMPLETED", completedAt: nowIso }, [...mask, "status", "completedAt"])],
      };
    }
    const chargedViews = asNumber(campaign["chargedViews"], 0) + 1;
    const viewsByCountry = { ...((campaign["viewsByCountry"] as Record<string, number>) ?? {}) };
    viewsByCountry[input.country || "ZZ"] = (viewsByCountry[input.country || "ZZ"] ?? 0) + 1;
    const spentByCountryMicro = { ...((campaign["spentByCountryMicro"] as Record<string, number>) ?? {}) };
    spentByCountryMicro[input.country || "ZZ"] = (spentByCountryMicro[input.country || "ZZ"] ?? 0) + cost;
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
              uid: input.viewerUid,
              day,
              count: capDay + 1,
              lastChargedAt: nowIso,
            }),
          },
        },
      ],
    };
  });
  if (outcome.charged && outcome.completed) {
    // The campaign reached its views; give back whatever is left of the hold.
    await refundAfterCompletion(fs, input.campaignId).catch(() => undefined);
  }
  return outcome;
}

async function refundAfterCompletion(fs: Firestore, campaignId: string) {
  const campaignPath = `adCampaigns/${campaignId}`;
  await fs.transact([campaignPath], async ([campaign]) => {
    if (!campaign || campaign["status"] !== "COMPLETED") return { result: null, writes: [] };
    const refund = refundableMinor(campaign);
    if (refund <= 0) return { result: null, writes: [] };
    const uid = String(campaign["advertiserUid"]);
    const now = new Date().toISOString();
    return {
      result: null,
      writes: [
        {
          update: {
            name: fs.docName(campaignPath),
            fields: encodeFields({ refundedMinor: asNumber(campaign["refundedMinor"], 0) + refund }),
          },
          updateMask: { fieldPaths: ["refundedMinor"] },
        },
        {
          transform: {
            document: fs.docName(`wallets/${uid}`),
            fieldTransforms: [{ fieldPath: "balanceMinor", increment: { integerValue: String(refund) } }],
          },
        },
        {
          update: {
            name: fs.docName(`ledger/adrefund_${campaignId}_${Date.now()}`),
            fields: encodeFields({
              uid,
              kind: "ad_budget_refund",
              description: `Unused ad budget returned — ${String(campaign["title"] ?? "campaign")}`,
              amountMinor: refund,
              currency: campaign["currency"] ?? null,
              campaignId,
              createdAt: now,
            }),
          },
          currentDocument: { exists: false },
        },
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
