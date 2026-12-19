import { currencyForCountry, normalizeCountryCode } from "./currency";
import { readPerMinuteRate, type PricingConfig } from "./pricing";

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

/**
 * The title's per-minute price right now, in the session's currency (smallest unit).
 * Used while a video is playing so a price change made in Zillionaire applies to people
 * already watching from their next billed second. Returns null when the current price can't
 * be read for that currency; the session then keeps the price it started with.
 */
export function liveTitleRateMinor(
  asset: Record<string, unknown> | null,
  pricing: PricingConfig,
  assetId: string,
  channelId: string,
  currency: string,
  viewerCountry?: string | null,
): number | null {
  if (!asset) return null;
  if (asset["pricingMode"] === "free" || asset["isFree"] === true) return 0;
  const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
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
  return rate >= 0 ? rate : null;
}
