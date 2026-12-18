import type { PricingConfig } from "./pricing";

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
    assetRates[currency] ??
    (asset["currency"] === currency ? asset["ratePerMinuteMinor"] : undefined);
  return typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0
    ? candidate
    : null;
}
