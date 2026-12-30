import { currencyForCountry, minorUnitDigits, normalizeCountryCode } from "./currency";
import {
  DEFAULT_EXCHANGE_RATES,
  readPerMinuteRate,
  roundRate,
  type PricingConfig,
} from "./pricing";

/** Rates per 1 USD (1 USD = X units of the currency). */
export type UsdRates = Record<string, number>;

/**
 * The owner's price for one country, when it is set and charged in the viewer's wallet
 * currency. Countries are priced in the currency their viewers' wallets settle in.
 */
export function titleCountryRateMinor(
  asset: Record<string, unknown> | null,
  country: unknown,
  walletCurrency: string,
): number | undefined {
  if (!asset) return undefined;
  const code = normalizeCountryCode(country);
  if (!code || currencyForCountry(code) !== walletCurrency) return undefined;
  const byCountry = asset["ratePerMinuteByCountry"];
  if (!byCountry || typeof byCountry !== "object") return undefined;
  const value = (byCountry as Record<string, unknown>)[code];
  const rate = readPerMinuteRate(value, -1);
  return rate >= 0 ? rate : undefined;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const isCurrency = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Z]{3}$/.test(value);

/**
 * Converts an amount in the smallest unit of one currency into another (fractions kept, up
 * to eight decimals). Returns null when either rate is missing.
 */
export function convertRateMinor(
  amountMinor: number,
  from: string,
  to: string,
  rates: UsdRates,
): number | null {
  if (from === to) return amountMinor;
  const fromRate = rates[from];
  const toRate = rates[to];
  if (!(typeof fromRate === "number" && fromRate > 0 && typeof toRate === "number" && toRate > 0))
    return null;
  const major = amountMinor / 10 ** minorUnitDigits(from);
  return roundRate((major / fromRate) * toRate * 10 ** minorUnitDigits(to));
}

/** Owner-set rates on top of the built-in table, for showing and charging per-minute prices. */
export function pricingRates(pricing: PricingConfig, live?: UsdRates | null): UsdRates {
  return {
    ...DEFAULT_EXCHANGE_RATES,
    ...(live ?? {}),
    ...Object.fromEntries(
      Object.entries(record(pricing.exchangeRates)).filter(
        ([code, value]) =>
          typeof value === "number" && value > 0 && DEFAULT_EXCHANGE_RATES[code] !== value,
      ),
    ),
    USD: 1,
  } as UsdRates;
}

export type ViewerRate = {
  /** Per-minute price in the viewer's currency (smallest unit, may be fractional). */
  rateMinor: number;
  currency: string;
  /** Currency the owner set the price in, when it was converted for this viewer. */
  convertedFrom: string | null;
};

/**
 * A title's per-minute price in the viewer's own currency. A price set for that currency (or
 * for the viewer's country) is used as it is. Otherwise the title's single price is converted
 * from the currency it was set in, so a viewer abroad sees ₦50 as about $0.03, never as $50.
 * Returns null when no price can be found.
 */
export function viewerRateMinor(input: {
  asset: Record<string, unknown> | null;
  channel?: Record<string, unknown> | null;
  pricing: PricingConfig;
  assetId: string;
  channelId: string;
  currency: string;
  viewerCountry?: string | null;
  rates: UsdRates;
}): ViewerRate | null {
  const { asset, pricing, assetId, channelId, currency, rates } = input;
  const channel = input.channel ?? {};
  if (asset && (asset["pricingMode"] === "free" || asset["isFree"] === true))
    return { rateMinor: 0, currency, convertedFrom: null };
  const configuredAsset = record(record(pricing["assetRatesById"])[assetId]);
  const configuredChannel = record(record(pricing["channelRatesById"])[channelId]);
  const assetRates = record(asset?.["ratePerMinuteByCurrency"]);
  const channelRates = record(channel["ratePerMinuteByCurrency"]);
  const direct =
    configuredAsset[currency] ??
    configuredChannel[currency] ??
    titleCountryRateMinor(asset, input.viewerCountry, currency) ??
    assetRates[currency] ??
    channelRates[currency];
  const directRate = readPerMinuteRate(direct, -1);
  if (directRate >= 0) return { rateMinor: directRate, currency, convertedFrom: null };

  const assetCurrency = isCurrency(asset?.["currency"])
    ? (asset!["currency"] as string)
    : isCurrency(channel["currency"])
      ? (channel["currency"] as string)
      : "NGN";
  const channelCurrency = isCurrency(channel["currency"]) ? (channel["currency"] as string) : "NGN";
  const firstOf = (map: Record<string, unknown>, preferred: string): [unknown, string] | null => {
    if (map[preferred] !== undefined) return [map[preferred], preferred];
    for (const code of ["NGN", "USD", ...Object.keys(map)]) {
      if (isCurrency(code) && readPerMinuteRate(map[code], -1) >= 0) return [map[code], code];
    }
    return null;
  };
  const defaults = record(pricing["defaultRatePerMinuteByCurrency"]);
  const candidates: Array<[unknown, string] | null> = [
    asset?.["ratePerMinuteMinor"] !== undefined
      ? [asset["ratePerMinuteMinor"], assetCurrency]
      : null,
    firstOf(configuredAsset, assetCurrency),
    firstOf(assetRates, assetCurrency),
    channel["ratePerMinuteMinor"] !== undefined
      ? [channel["ratePerMinuteMinor"], channelCurrency]
      : null,
    firstOf(configuredChannel, channelCurrency),
    firstOf(channelRates, channelCurrency),
    defaults[currency] !== undefined ? [defaults[currency], currency] : null,
    pricing.defaultRatePerMinuteMinor !== undefined
      ? [pricing.defaultRatePerMinuteMinor, "NGN"]
      : null,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const rate = readPerMinuteRate(candidate[0], -1);
    if (rate < 0) continue;
    const converted = convertRateMinor(rate, candidate[1], currency, rates);
    if (converted === null) continue;
    return {
      rateMinor: converted,
      currency,
      convertedFrom: candidate[1] === currency ? null : candidate[1],
    };
  }
  return null;
}

/**
 * The smallest wallet balance needed to start a paid title, in the viewer's currency.
 * Minimums stored without a currency are in the title's own currency and are converted;
 * without any minimum, one minute of watching is enough.
 */
export function viewerMinimumBalanceMinor(input: {
  asset: Record<string, unknown> | null;
  channel?: Record<string, unknown> | null;
  pricing: PricingConfig;
  currency: string;
  rateMinor: number;
  rates: UsdRates;
}): number {
  const { asset, pricing, currency, rates } = input;
  const channel = input.channel ?? {};
  const toMinor = (value: unknown): number | undefined => {
    const num =
      typeof value === "number"
        ? value
        : typeof value === "string" && value.trim() !== ""
          ? Number(value)
          : Number.NaN;
    return Number.isFinite(num) && num >= 0 ? num : undefined;
  };
  const assetCurrency = isCurrency(asset?.["currency"])
    ? (asset!["currency"] as string)
    : isCurrency(channel["currency"])
      ? (channel["currency"] as string)
      : "NGN";
  const channelCurrency = isCurrency(channel["currency"]) ? (channel["currency"] as string) : "NGN";
  const candidates: Array<[unknown, string]> = [
    [record(asset?.["minimumBalanceByCurrency"])[currency], currency],
    [record(channel["minimumBalanceByCurrency"])[currency], currency],
    [asset?.["minimumBalanceMinor"], assetCurrency],
    [channel["minimumBalanceMinor"], channelCurrency],
    [record(pricing["minimumSessionBalanceByCurrency"])[currency], currency],
    [pricing["minimumSessionBalanceMinor"], "NGN"],
  ];
  for (const [value, from] of candidates) {
    const amount = toMinor(value);
    if (amount === undefined) continue;
    const converted = convertRateMinor(amount, from, currency, rates);
    if (converted === null) continue;
    const whole = Math.ceil(converted - 1e-9);
    if (Number.isSafeInteger(whole)) return whole;
  }
  return Math.max(1, Math.ceil(input.rateMinor - 1e-9));
}

/**
 * The title's per-minute price right now, in the session's currency (smallest unit).
 * Used while a video is playing so a price change made in Zillionaire applies to people
 * already watching from their next billed second. With `rates`, a title priced only in
 * another currency is converted. Returns null when the current price can't be read; the
 * session then keeps the price it started with.
 */
export function liveTitleRateMinor(
  asset: Record<string, unknown> | null,
  pricing: PricingConfig,
  assetId: string,
  channelId: string,
  currency: string,
  viewerCountry?: string | null,
  rates?: UsdRates,
): number | null {
  if (!asset) return null;
  if (asset["pricingMode"] === "free" || asset["isFree"] === true) return 0;
  const configuredAsset = record(record(pricing["assetRatesById"])[assetId]);
  const configuredChannel = record(record(pricing["channelRatesById"])[channelId]);
  const assetRates = record(asset["ratePerMinuteByCurrency"]);
  const candidate =
    configuredAsset[currency] ??
    configuredChannel[currency] ??
    titleCountryRateMinor(asset, viewerCountry, currency) ??
    assetRates[currency] ??
    (asset["currency"] === currency ? asset["ratePerMinuteMinor"] : undefined);
  // Per-minute prices may carry up to eight decimals of the currency's smallest unit.
  const rate = readPerMinuteRate(candidate, -1);
  if (rate >= 0) return rate;
  if (!rates) return null;
  return (
    viewerRateMinor({
      asset,
      pricing,
      assetId,
      channelId,
      currency,
      viewerCountry: viewerCountry ?? null,
      rates,
    })?.rateMinor ?? null
  );
}
