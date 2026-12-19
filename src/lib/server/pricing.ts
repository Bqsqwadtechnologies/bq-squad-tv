import { cachedConfigDoc } from "./config-cache";
import { ApiError, type Firestore } from "./firebase-admin";
import { currencyForCountry, normalizeCountryCode } from "./currency";

export type RateSourceRule =
  | "promo_window"
  | "event_window"
  | "episode_override"
  | "title_country_rate"
  | "title_rate"
  | "title_base_country_rate"
  | "country_rule"
  | "series_rate"
  | "live_stream_rate"
  | "channel_rate"
  | "category_rate"
  | "bundle"
  | "platform_default";

export type ResolvedRate = {
  ratePerMinuteMinor: number;
  microPerSecond: number; // ratePerMinuteMinor * 1_000_000 / 60
  sourceRule: RateSourceRule;
  effectiveFrom: string;
  effectiveUntil: string | null;
  version: number;
  isFree: boolean;
  promoLabel?: string;
  currency?: string;
  countryCode?: string;
};

export type PricingResolutionContext = {
  now?: number; // epoch ms
  countryCode?: string | null;
  channelId?: string | null;
  assetId?: string | null;
  seriesId?: string | null;
  episodeId?: string | null;
  categoryId?: string | null;
  liveStreamId?: string | null;
  platformDefaultMinor?: number;
  currency?: string;
  titleCountryRates?: Record<string, number>;
  titleBasePriceUsdMinor?: number;
};

export type EventWindow = {
  id: string;
  channelId: string;
  startIso: string;
  endIso: string;
  ratePerHourMinor: number;
  title?: string;
};

export type PromoPricingWindow = {
  id: string;
  targetType: "movie" | "series" | "episode" | "channel" | "live_stream" | "category" | "global";
  targetId?: string;
  overrideRateMinor?: number; // Can be 0 for 100% free promo
  discountPercent?: number; // 1-100
  startIso: string;
  endIso: string;
  label: string;
  active: boolean;
};

export type ContentBundle = {
  id: string;
  title: string;
  description: string;
  assetIds: string[];
  priceMinor: number;
  currency: string;
  durationDays: number;
  active: boolean;
};

export type CountryPricingMode = "automatic" | "percent_adjustment" | "fixed";
export type CountryRoundingRule = "none" | "nearest_10" | "nearest_50" | "price_point_99";

export type CountryPricingRule = {
  countryCode: string; // ISO 3166-1 alpha-2, e.g. "US", "GB", "NG"
  currency: string; // ISO 4217, e.g. "USD", "GBP", "NGN"
  mode: CountryPricingMode;
  enabled: boolean;
  multiplier?: number; // default 1.0 for automatic
  adjustmentPercent?: number; // e.g. +10 or -10 for percent_adjustment
  fixedRatePerMinuteMinor?: number; // for fixed mode
  exchangeRateToUsd?: number; // 1 USD = X local currency units
  minimumRateMinor?: number;
  maximumRateMinor?: number;
  roundingRule?: CountryRoundingRule;
  effectiveFrom?: string;
  effectiveUntil?: string | null;
  updatedBy?: string;
  updatedAt?: string;
};

export const DEFAULT_BASE_PRICE_USD_MINOR = 5; // $0.05 / min in USD minor units (5 cents)

/**
 * Default exchange rates: 1 USD = X local currency units, for every ISO 4217 currency.
 * Original rates kept for existing currencies; others are market rates from 19 Dec 2026. Owners override any of them in Pricing → exchange rates.
 */
export const DEFAULT_EXCHANGE_RATES: Readonly<Record<string, number>> = {
  AED: 3.6725,
  AFN: 66.8354,
  ALL: 83.4187,
  AMD: 358.4006,
  ANG: 1.79,
  AOA: 928.808,
  ARS: 1622.94,
  AUD: 1.52,
  AWG: 1.79,
  AZN: 1.6993,
  BAM: 1.8292,
  BBD: 2.0,
  BDT: 124.5693,
  BGN: 1.8292,
  BHD: 0.376,
  BIF: 3014.72,
  BMD: 1.0,
  BND: 1.3022,
  BOB: 11.8009,
  BRL: 5.4,
  BSD: 1.0,
  BTN: 92.4699,
  BWP: 14.7631,
  BYN: 3.0261,
  BZD: 2.0,
  CAD: 1.36,
  CDF: 2281.26,
  CHF: 0.868736,
  CLF: 0.025639,
  CLP: 1013.42,
  CNH: 6.7093,
  CNY: 6.7103,
  COP: 3470.82,
  CRC: 441.6994,
  CUP: 24.0,
  CVE: 103.1262,
  CZK: 22.9156,
  DJF: 177.721,
  DKK: 6.9856,
  DOP: 61.5824,
  DZD: 139.9358,
  EGP: 54.1451,
  ERN: 15.0,
  ETB: 161.959,
  EUR: 0.92,
  FJD: 2.3408,
  FKP: 0.782578,
  FOK: 6.9832,
  GBP: 0.79,
  GEL: 2.5867,
  GGP: 0.782578,
  GHS: 15.2,
  GIP: 0.782578,
  GMD: 74.8037,
  GNF: 8924.95,
  GTQ: 7.645,
  GYD: 209.6009,
  HKD: 7.8351,
  HNL: 26.8376,
  HRK: 7.0467,
  HTG: 131.1597,
  HUF: 341.8272,
  IDR: 18434.01,
  ILS: 3.3215,
  IMP: 0.782578,
  INR: 83.5,
  IQD: 1513.88,
  IRR: 1961999.76,
  ISK: 127.3164,
  JEP: 0.782578,
  JMD: 158.5194,
  JOD: 0.709,
  JPY: 155.0,
  KES: 130.0,
  KGS: 87.4735,
  KHR: 4073.76,
  KID: 1.5477,
  KMF: 460.1166,
  KRW: 1343.96,
  KWD: 0.312418,
  KYD: 0.833333,
  KZT: 463.4223,
  LAK: 22431.82,
  LBP: 89500.0,
  LKR: 333.1799,
  LRD: 161.4011,
  LSL: 17.7483,
  LYD: 6.5345,
  MAD: 10.3317,
  MDL: 18.6735,
  MGA: 4614.39,
  MKD: 57.4321,
  MMK: 2095.76,
  MNT: 3633.56,
  MOP: 8.0701,
  MRU: 40.9981,
  MUR: 47.0582,
  MVR: 15.4304,
  MWK: 1744.6,
  MXN: 18.2,
  MYR: 4.1858,
  MZN: 63.7813,
  NAD: 17.7483,
  NGN: 1550.0,
  NIO: 36.7573,
  NOK: 9.9918,
  NPR: 147.9518,
  NZD: 1.8673,
  OMR: 0.384497,
  PAB: 1.0,
  PEN: 3.4738,
  PGK: 4.5148,
  PHP: 64.16,
  PKR: 276.809,
  PLN: 4.1477,
  PYG: 6237.06,
  QAR: 3.64,
  RON: 4.9973,
  RSD: 110.0413,
  RUB: 83.271,
  RWF: 1482.38,
  SAR: 3.75,
  SBD: 8.125,
  SCR: 14.4981,
  SDG: 510.737,
  SEK: 10.5411,
  SGD: 1.3022,
  SHP: 0.782578,
  SLE: 22.9823,
  SLL: 22982.33,
  SOS: 571.1959,
  SRD: 37.516,
  SSP: 6214.69,
  STN: 22.9138,
  SYP: 121.5813,
  SZL: 17.7483,
  THB: 34.2194,
  TJS: 9.2787,
  TMT: 3.5,
  TND: 3.1115,
  TOP: 2.4506,
  TRY: 51.3974,
  TTD: 6.7568,
  TVD: 1.5477,
  TWD: 33.1159,
  TZS: 2746.18,
  UAH: 45.2354,
  UGX: 4069.58,
  USD: 1.0,
  UYU: 41.6885,
  UZS: 12164.17,
  VES: 947.4028,
  VND: 26026.4,
  VUV: 123.0165,
  WST: 2.8356,
  XAF: 605.0,
  XCD: 2.7,
  XCG: 1.79,
  XDR: 0.752411,
  XOF: 605.0,
  XPF: 111.6062,
  YER: 236.1785,
  ZAR: 18.5,
  ZMW: 21.9945,
  ZWG: 26.3451,
  ZWL: 26.3451,
};

export type PricingConfig = {
  version: number;
  defaultRatePerMinuteMinor: number;
  basePricePerMinuteUsdMinor?: number;
  minimumSessionBalanceByCurrency?: Record<string, number>;
  currencyRates?: Record<string, number>;
  minimumSessionBalanceMinor?: number;
  dailySpendLimitByCurrency?: Record<string, number>;
  producerShareBpsByChannel?: Record<string, number>;
  defaultProducerShareBps?: number;
  maxConcurrentSessions?: number;
  walletTopupsByCurrency?: Record<string, Record<string, unknown>>;
  walletTopups?: Record<string, unknown>;
  categoryRatesMinor?: Record<string, number>;
  channelRatesPerHourMinor?: Record<string, number>;
  seriesRatesPerMinuteMinor?: Record<string, number>;
  titleRatesPerMinuteMinor?: Record<string, number>;
  episodeRatesPerMinuteMinor?: Record<string, number>;
  liveStreamRatesPerMinuteMinor?: Record<string, number>;

  // Multicurrency maps
  channelRatesById?: Record<string, Record<string, number>>;
  assetRatesById?: Record<string, Record<string, number>>;
  seriesRatesById?: Record<string, Record<string, number>>;
  episodeRatesById?: Record<string, Record<string, number>>;
  categoryRatesById?: Record<string, Record<string, number>>;
  liveStreamRatesById?: Record<string, Record<string, number>>;
  defaultRatePerMinuteByCurrency?: Record<string, number>;

  // Batch N7 Country Pricing Engine
  countryRules?: Record<string, CountryPricingRule>;
  exchangeRates?: Record<string, number>;

  eventWindows?: EventWindow[];
  promoPricingWindows?: PromoPricingWindow[];
  bundles?: ContentBundle[];

  effectiveDate?: string;
  updatedAt?: string;
  updatedBy?: string;
};

export function getDefaultPricingConfig(): PricingConfig {
  return {
    version: 1,
    defaultRatePerMinuteMinor: 200,
    basePricePerMinuteUsdMinor: DEFAULT_BASE_PRICE_USD_MINOR,
    currencyRates: {
      USD: 5,
      GBP: 4,
      EUR: 5,
      NGN: 200,
    },
    exchangeRates: DEFAULT_EXCHANGE_RATES,
    countryRules: {},
  };
}

export async function getPricingConfig(fs: Firestore): Promise<PricingConfig> {
  const config = await cachedConfigDoc(fs, "config/pricing");
  if (!config) {
    return {
      version: 1,
      defaultRatePerMinuteMinor: 200,
      basePricePerMinuteUsdMinor: DEFAULT_BASE_PRICE_USD_MINOR,
    };
  }
  const version = typeof config["version"] === "number" ? config["version"] : 1;
  const defaultRatePerMinuteMinor =
    typeof config["defaultRatePerMinuteMinor"] === "number"
      ? config["defaultRatePerMinuteMinor"]
      : 200;
  const basePricePerMinuteUsdMinor =
    typeof config["basePricePerMinuteUsdMinor"] === "number"
      ? config["basePricePerMinuteUsdMinor"]
      : DEFAULT_BASE_PRICE_USD_MINOR;

  return {
    ...config,
    version,
    defaultRatePerMinuteMinor,
    basePricePerMinuteUsdMinor,
  } as PricingConfig;
}

/** Per-minute prices keep up to eight decimals of the currency's smallest unit. */
export const RATE_DECIMALS = 8;
const RATE_FACTOR = 10 ** RATE_DECIMALS;

/** Rounds a per-minute rate (in minor units) to the supported eight decimals. */
export function roundRate(value: number): number {
  return Math.round(value * RATE_FACTOR) / RATE_FACTOR;
}

/**
 * Validates a per-minute rate in minor units. Rates may be fractional
 * (e.g. 0.05 cents per minute); wallet balances and charges stay whole minor units.
 */
export function requirePerMinuteRate(value: unknown, fieldName: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > Number.MAX_SAFE_INTEGER / RATE_FACTOR
  ) {
    throw new ApiError(
      400,
      "INVALID_PRICE",
      `${fieldName} must be a non-negative per-minute price in minor currency units.`,
    );
  }
  return roundRate(value);
}

/** Reads a stored per-minute rate, returning the fallback when it is missing or invalid. */
export function readPerMinuteRate(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? roundRate(value)
    : fallback;
}

/**
 * Whole-minor-unit rate for older app versions that read `ratePerMinuteMinor` as an integer.
 * Rounds up so a paid title never looks free.
 */
export function clientRateMinor(rate: number): number {
  if (!(rate > 0)) return 0;
  return Math.max(1, Math.ceil(roundRate(rate) - 1e-9));
}

export function applyRoundingRule(amountMinor: number, rule?: CountryRoundingRule): number {
  if (!rule || rule === "none") return roundRate(amountMinor);
  if (rule === "nearest_10") return Math.max(0, Math.round(amountMinor / 10) * 10);
  if (rule === "nearest_50") return Math.max(0, Math.round(amountMinor / 50) * 50);
  if (rule === "price_point_99") {
    if (amountMinor < 100) return 99;
    return Math.max(99, Math.floor(amountMinor / 100) * 100 + 99);
  }
  return roundRate(amountMinor);
}

export function computeCountryRatePerMinute(
  basePriceUsdMinor: number,
  rule: CountryPricingRule,
  exchangeRates: Record<string, number> = DEFAULT_EXCHANGE_RATES,
): {
  ratePerMinuteMinor: number;
  per90MinFilmMinor: number;
  currency: string;
} {
  const currency = rule.currency || currencyForCountry(rule.countryCode);
  let rate: number;

  if (rule.mode === "fixed") {
    rate = rule.fixedRatePerMinuteMinor ?? 0;
  } else {
    const rateToUsd =
      rule.exchangeRateToUsd ?? exchangeRates[currency] ?? DEFAULT_EXCHANGE_RATES[currency] ?? 1.0;

    let computed = basePriceUsdMinor * rateToUsd;

    if (rule.mode === "automatic") {
      const multiplier = rule.multiplier ?? 1.0;
      computed = computed * multiplier;
    } else if (rule.mode === "percent_adjustment") {
      const pct = rule.adjustmentPercent ?? 0;
      computed = computed * (1 + pct / 100);
    }

    rate = applyRoundingRule(computed, rule.roundingRule);
  }

  if (typeof rule.minimumRateMinor === "number") {
    rate = Math.max(rule.minimumRateMinor, rate);
  }
  if (typeof rule.maximumRateMinor === "number") {
    rate = Math.min(rule.maximumRateMinor, rate);
  }

  const ratePerMinuteMinor = Math.max(0, roundRate(rate));
  const per90MinFilmMinor = roundRate(ratePerMinuteMinor * 90);

  return {
    ratePerMinuteMinor,
    per90MinFilmMinor,
    currency,
  };
}

/**
 * Batch N7 viewer country rate resolver.
 * Resolution order for a viewer:
 * 1. Title price for that country
 * 2. Title base (USD) * country rule
 * 3. Global country rule
 * 4. Default currency rate or converted base USD rate
 *
 * CRITICAL RULE (Batch N7):
 * Missing rate raises an owner alert / log, and NEVER falls back to naira
 * for non-Nigerian viewers.
 */
export function resolveViewerCountryRate(
  countryCodeRaw: string,
  context: PricingResolutionContext,
  config: PricingConfig,
): ResolvedRate {
  const countryCode = normalizeCountryCode(countryCodeRaw) || "US";
  const currency = context.currency || currencyForCountry(countryCode);
  const now = context.now ?? Date.now();
  const version = config.version || 1;
  const baseEffectiveFrom = config.effectiveDate || new Date(0).toISOString();
  const rates = { ...DEFAULT_EXCHANGE_RATES, ...(config.exchangeRates || {}) };

  // 1. Title price for that country
  if (context.titleCountryRates && context.titleCountryRates[countryCode] !== undefined) {
    const rate = Math.max(0, context.titleCountryRates[countryCode]);
    return {
      ratePerMinuteMinor: rate,
      microPerSecond: Math.round((rate * 1_000_000) / 60),
      sourceRule: "title_country_rate",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: rate === 0,
      currency,
      countryCode,
    };
  }

  const countryRule = config.countryRules?.[countryCode];

  // 2. Title base price (USD) * country rule
  if (typeof context.titleBasePriceUsdMinor === "number" && context.titleBasePriceUsdMinor >= 0) {
    if (countryRule && countryRule.enabled !== false) {
      const computed = computeCountryRatePerMinute(
        context.titleBasePriceUsdMinor,
        countryRule,
        rates,
      );
      return {
        ratePerMinuteMinor: computed.ratePerMinuteMinor,
        microPerSecond: Math.round((computed.ratePerMinuteMinor * 1_000_000) / 60),
        sourceRule: "title_base_country_rate",
        effectiveFrom: baseEffectiveFrom,
        effectiveUntil: null,
        version,
        isFree: computed.ratePerMinuteMinor === 0,
        currency: computed.currency,
        countryCode,
      };
    }
  }

  // 3. Global country rule
  if (countryRule && countryRule.enabled !== false) {
    const baseUsd = config.basePricePerMinuteUsdMinor ?? DEFAULT_BASE_PRICE_USD_MINOR;
    const computed = computeCountryRatePerMinute(baseUsd, countryRule, rates);
    return {
      ratePerMinuteMinor: computed.ratePerMinuteMinor,
      microPerSecond: Math.round((computed.ratePerMinuteMinor * 1_000_000) / 60),
      sourceRule: "country_rule",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: computed.ratePerMinuteMinor === 0,
      currency: computed.currency,
      countryCode,
    };
  }

  // 4. Fallback: Currency default rate or USD rate converted (NEVER NGN unless country is NG!)
  const curDefault = config.defaultRatePerMinuteByCurrency?.[currency];
  if (curDefault !== undefined) {
    const rate = Math.max(0, curDefault);
    return {
      ratePerMinuteMinor: rate,
      microPerSecond: Math.round((rate * 1_000_000) / 60),
      sourceRule: "platform_default",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: rate === 0,
      currency,
      countryCode,
    };
  }

  // Convert base USD rate to the viewer's currency
  const exchangeRate = rates[currency] ?? (currency === "USD" ? 1.0 : undefined);
  if (exchangeRate !== undefined) {
    const baseUsd = config.basePricePerMinuteUsdMinor ?? DEFAULT_BASE_PRICE_USD_MINOR;
    const rate = Math.max(0, roundRate(baseUsd * exchangeRate));
    return {
      ratePerMinuteMinor: rate,
      microPerSecond: Math.round((rate * 1_000_000) / 60),
      sourceRule: "platform_default",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: rate === 0,
      currency,
      countryCode,
    };
  }

  // If currency rate is completely missing and country is NOT NG, charge in USD (NEVER fall back to NGN!)
  const safeCurrency = countryCode === "NG" ? "NGN" : "USD";
  const defaultRate =
    safeCurrency === "NGN"
      ? (config.defaultRatePerMinuteMinor ?? 200)
      : (config.basePricePerMinuteUsdMinor ?? DEFAULT_BASE_PRICE_USD_MINOR);

  return {
    ratePerMinuteMinor: defaultRate,
    microPerSecond: Math.round((defaultRate * 1_000_000) / 60),
    sourceRule: "platform_default",
    effectiveFrom: baseEffectiveFrom,
    effectiveUntil: null,
    version,
    isFree: defaultRate === 0,
    currency: safeCurrency,
    countryCode,
  };
}

/**
 * Pure rate resolver implementing owner pricing hierarchy:
 * 1. Active Promotional Pricing Window (highest priority - discount or free override)
 * 2. Active Channel Programme / Event Window (live)
 * 3. Country-specific rate (if countryCode provided)
 * 4. Episode Override
 * 5. Title / Movie Rate (VOD)
 * 6. Series Rate
 * 7. Live Stream Rate
 * 8. Channel Default Rate (hourly / 60)
 * 9. Category Default Rate
 * 10. Platform Default Rate
 */
export function resolveRate(
  config: PricingConfig,
  context: PricingResolutionContext,
): ResolvedRate {
  const now = context.now ?? Date.now();
  const version = config.version || 1;
  const baseEffectiveFrom = config.effectiveDate || new Date(0).toISOString();
  const cur =
    context.currency ?? (context.countryCode ? currencyForCountry(context.countryCode) : "USD");

  // Helper to extract currency rate or direct rate
  function getRate(
    multicurrencyMap?: Record<string, Record<string, number>>,
    directMap?: Record<string, number>,
    key?: string | null,
  ): number | undefined {
    if (!key) return undefined;
    if (multicurrencyMap?.[key]?.[cur] !== undefined) {
      return multicurrencyMap[key][cur];
    }
    if (directMap?.[key] !== undefined) {
      return directMap[key];
    }
    return undefined;
  }

  // 1. Promotional Window
  if (config.promoPricingWindows && Array.isArray(config.promoPricingWindows)) {
    const activePromo = config.promoPricingWindows.find((p) => {
      if (!p.active) return false;
      const startMs = Date.parse(p.startIso);
      const endMs = Date.parse(p.endIso);
      if (now < startMs || now >= endMs) return false;

      if (p.targetType === "global") return true;
      if (p.targetType === "movie" && p.targetId === context.assetId) return true;
      if (p.targetType === "episode" && p.targetId === context.episodeId) return true;
      if (p.targetType === "series" && p.targetId === context.seriesId) return true;
      if (p.targetType === "channel" && p.targetId === context.channelId) return true;
      if (p.targetType === "live_stream" && p.targetId === context.liveStreamId) return true;
      if (p.targetType === "category" && p.targetId === context.categoryId) return true;
      return false;
    });

    if (activePromo) {
      if (activePromo.overrideRateMinor !== undefined) {
        const rate = Math.max(0, activePromo.overrideRateMinor);
        return {
          ratePerMinuteMinor: rate,
          microPerSecond: Math.round((rate * 1_000_000) / 60),
          sourceRule: "promo_window",
          effectiveFrom: activePromo.startIso,
          effectiveUntil: activePromo.endIso,
          version,
          isFree: rate === 0,
          promoLabel: activePromo.label,
          currency: cur,
        };
      }
    }
  }

  // 2. Channel Event/Programme Time Window
  if (context.channelId && config.eventWindows && Array.isArray(config.eventWindows)) {
    const activeWindow = config.eventWindows.find((w) => {
      if (w.channelId !== context.channelId) return false;
      const startMs = Date.parse(w.startIso);
      const endMs = Date.parse(w.endIso);
      return now >= startMs && now < endMs;
    });
    if (activeWindow && typeof activeWindow.ratePerHourMinor === "number") {
      const ratePerMinuteMinor = Math.max(0, Math.round(activeWindow.ratePerHourMinor / 60));
      const microPerSecond = Math.round((activeWindow.ratePerHourMinor * 1_000_000) / 3600);
      return {
        ratePerMinuteMinor,
        microPerSecond,
        sourceRule: "event_window",
        effectiveFrom: activeWindow.startIso,
        effectiveUntil: activeWindow.endIso,
        version,
        isFree: ratePerMinuteMinor === 0,
        currency: cur,
      };
    }
  }

  // 3. Country-specific rule if countryCode is passed
  if (context.countryCode) {
    return resolveViewerCountryRate(context.countryCode, context, config);
  }

  // 4. Episode Override
  const epRate = getRate(
    config.episodeRatesById,
    config.episodeRatesPerMinuteMinor,
    context.episodeId,
  );
  if (epRate !== undefined) {
    const rate = Math.max(0, epRate);
    return {
      ratePerMinuteMinor: rate,
      microPerSecond: Math.round((rate * 1_000_000) / 60),
      sourceRule: "episode_override",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: rate === 0,
      currency: cur,
    };
  }

  // 5. Title / Movie rate
  const titleRate = getRate(
    config.assetRatesById,
    config.titleRatesPerMinuteMinor,
    context.assetId,
  );
  if (titleRate !== undefined) {
    const rate = Math.max(0, titleRate);
    return {
      ratePerMinuteMinor: rate,
      microPerSecond: Math.round((rate * 1_000_000) / 60),
      sourceRule: "title_rate",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: rate === 0,
      currency: cur,
    };
  }

  // 6. Series rate
  const serRate = getRate(
    config.seriesRatesById,
    config.seriesRatesPerMinuteMinor,
    context.seriesId,
  );
  if (serRate !== undefined) {
    const rate = Math.max(0, serRate);
    return {
      ratePerMinuteMinor: rate,
      microPerSecond: Math.round((rate * 1_000_000) / 60),
      sourceRule: "series_rate",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: rate === 0,
      currency: cur,
    };
  }

  // 7. Live Stream rate
  const liveRate = getRate(
    config.liveStreamRatesById,
    config.liveStreamRatesPerMinuteMinor,
    context.liveStreamId,
  );
  if (liveRate !== undefined) {
    const rate = Math.max(0, liveRate);
    return {
      ratePerMinuteMinor: rate,
      microPerSecond: Math.round((rate * 1_000_000) / 60),
      sourceRule: "live_stream_rate",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: rate === 0,
      currency: cur,
    };
  }

  // 8. Channel rate (hourly / 60)
  const chanRate = getRate(
    config.channelRatesById,
    config.channelRatesPerHourMinor,
    context.channelId,
  );
  if (chanRate !== undefined) {
    const ratePerMinuteMinor = Math.max(0, Math.round(chanRate / 60));
    const microPerSecond = Math.round((chanRate * 1_000_000) / 3600);
    return {
      ratePerMinuteMinor,
      microPerSecond,
      sourceRule: "channel_rate",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: ratePerMinuteMinor === 0,
      currency: cur,
    };
  }

  // 9. Category rate
  const catRate = getRate(config.categoryRatesById, config.categoryRatesMinor, context.categoryId);
  if (catRate !== undefined) {
    const rate = Math.max(0, catRate);
    return {
      ratePerMinuteMinor: rate,
      microPerSecond: Math.round((rate * 1_000_000) / 60),
      sourceRule: "category_rate",
      effectiveFrom: baseEffectiveFrom,
      effectiveUntil: null,
      version,
      isFree: rate === 0,
      currency: cur,
    };
  }

  // 10. Platform default
  const curDefault = config.defaultRatePerMinuteByCurrency?.[cur];
  const defaultRate = Math.max(
    0,
    context.platformDefaultMinor ?? curDefault ?? config.defaultRatePerMinuteMinor ?? 200,
  );
  return {
    ratePerMinuteMinor: defaultRate,
    microPerSecond: Math.round((defaultRate * 1_000_000) / 60),
    sourceRule: "platform_default",
    effectiveFrom: baseEffectiveFrom,
    effectiveUntil: null,
    version,
    isFree: defaultRate === 0,
    currency: cur,
  };
}

export function requireMinorUnitAmount(value: unknown, fieldName: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(
      400,
      "INVALID_PRICE",
      `${fieldName} must be a non-negative integer in minor currency units.`,
    );
  }
  return value;
}

/**
 * Batch N7: Apply bulk percentage adjustment across specified country rules.
 */
export function applyBulkCountryAdjustment(
  rules: Record<string, CountryPricingRule>,
  paramA: number | string[],
  paramB?: number,
): Record<string, CountryPricingRule> {
  let countryCodes: string[];
  let adjustmentPercent: number;

  if (typeof paramA === "number") {
    adjustmentPercent = paramA;
    countryCodes = Object.keys(rules);
  } else {
    countryCodes = Array.isArray(paramA) ? paramA : Object.keys(rules);
    adjustmentPercent = typeof paramB === "number" ? paramB : 0;
  }

  const updated = { ...rules };
  const now = new Date().toISOString();
  for (const code of countryCodes) {
    const existing = updated[code] ?? {
      countryCode: code,
      currency: currencyForCountry(code),
      mode: "percent_adjustment",
      enabled: true,
    };
    updated[code] = {
      ...existing,
      mode: "percent_adjustment",
      adjustmentPercent,
      updatedAt: now,
    };
  }
  return updated;
}

/**
 * Batch N7: Export country pricing rules to CSV format.
 */
export function exportCountryPricingRulesCsv(
  rules: Record<string, CountryPricingRule>,
  basePriceUsdMinor = DEFAULT_BASE_PRICE_USD_MINOR,
  exchangeRates: Record<string, number> = DEFAULT_EXCHANGE_RATES,
): string {
  const headers = [
    "countryCode",
    "currency",
    "mode",
    "enabled",
    "multiplier",
    "adjustmentPercent",
    "fixedRatePerMinuteMinor",
    "exchangeRateToUsd",
    "roundingRule",
    "ratePerMinuteMinor",
    "per90MinFilmMinor",
  ];
  const rows = Object.values(rules).map((rule) => {
    const computed = computeCountryRatePerMinute(basePriceUsdMinor, rule, exchangeRates);
    return [
      rule.countryCode,
      rule.currency,
      rule.mode,
      rule.enabled ? "true" : "false",
      rule.multiplier ?? 1.0,
      rule.adjustmentPercent ?? 0,
      rule.fixedRatePerMinuteMinor ?? "",
      rule.exchangeRateToUsd ?? "",
      rule.roundingRule ?? "none",
      computed.ratePerMinuteMinor,
      computed.per90MinFilmMinor,
    ].join(",");
  });
  return [headers.join(","), ...rows].join("\n");
}

/**
 * Batch N7: Parse imported CSV text into CountryPricingRule objects.
 */
export function parseCountryPricingRulesCsv(csvText: string): Partial<CountryPricingRule>[] {
  const lines = csvText.trim().split("\n");
  if (lines.length < 2) return [];
  const headerLine = lines[0]?.trim() ?? "";
  const headers = headerLine.split(",").map((h) => h.trim());
  const rules: Partial<CountryPricingRule>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? "";
    if (!line) continue;
    const parts = line.split(",").map((p) => p.trim());
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = parts[idx] ?? "";
    });

    const countryCode = (row["countryCode"] || "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) continue;

    const mode = ["automatic", "percent_adjustment", "fixed"].includes(row["mode"] || "")
      ? (row["mode"] as CountryPricingMode)
      : "automatic";

    const rule: Partial<CountryPricingRule> = {
      countryCode,
      currency: (row["currency"] || currencyForCountry(countryCode)).toUpperCase(),
      mode,
      enabled: row["enabled"] !== "false",
      roundingRule: (["none", "nearest_10", "nearest_50", "price_point_99"].includes(
        row["roundingRule"] || "",
      )
        ? row["roundingRule"]
        : "none") as CountryRoundingRule,
    };

    if (row["multiplier"]) {
      const m = parseFloat(row["multiplier"]);
      if (!isNaN(m) && m > 0) rule.multiplier = m;
    }
    if (row["adjustmentPercent"]) {
      const a = parseFloat(row["adjustmentPercent"]);
      if (!isNaN(a)) rule.adjustmentPercent = a;
    }
    if (row["fixedRatePerMinuteMinor"]) {
      const f = parseInt(row["fixedRatePerMinuteMinor"], 10);
      if (!isNaN(f) && f >= 0) rule.fixedRatePerMinuteMinor = f;
    }
    if (row["exchangeRateToUsd"]) {
      const e = parseFloat(row["exchangeRateToUsd"]);
      if (!isNaN(e) && e > 0) rule.exchangeRateToUsd = e;
    }

    rules.push(rule);
  }
  return rules;
}
