// A price the Zillionaire gives one viewer: a percentage of every title's normal price
// (e.g. 50 = half price, 0 = free) or a fixed per-minute rate in the viewer's wallet currency.
// Stored on users/{uid}.customPricing and applied when a viewing session starts, so the
// per-minute billing engine keeps working exactly as before with the adjusted rate.

import { roundRate } from "./pricing";

export type ViewerCustomPricing =
  | { mode: "percent"; percent: number; expiresAt?: string | null; note?: string | null }
  | {
      mode: "fixed";
      currency: string;
      ratePerMinuteMinor: number;
      expiresAt?: string | null;
      note?: string | null;
    };

export function readViewerCustomPricing(
  value: unknown,
  now: Date = new Date(),
): ViewerCustomPricing | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const expiresAt = typeof raw["expiresAt"] === "string" ? raw["expiresAt"] : null;
  if (expiresAt) {
    const ends = Date.parse(expiresAt);
    if (Number.isFinite(ends) && ends <= now.getTime()) return null;
  }
  if (raw["mode"] === "percent") {
    const percent = Number(raw["percent"]);
    if (!Number.isFinite(percent) || percent < 0 || percent > 1000) return null;
    return { mode: "percent", percent, expiresAt };
  }
  if (raw["mode"] === "fixed") {
    const rate = Number(raw["ratePerMinuteMinor"]);
    const currency = typeof raw["currency"] === "string" ? raw["currency"].toUpperCase() : "";
    if (!Number.isFinite(rate) || rate < 0 || !/^[A-Z]{3}$/.test(currency)) return null;
    return { mode: "fixed", currency, ratePerMinuteMinor: roundRate(rate), expiresAt };
  }
  return null;
}

/** True when the viewer's custom price makes every paid title free for them. */
export function customPriceIsFree(pricing: ViewerCustomPricing | null, currency: string): boolean {
  if (!pricing) return false;
  if (pricing.mode === "percent") return pricing.percent === 0;
  return pricing.currency === currency && pricing.ratePerMinuteMinor === 0;
}

/** The per-minute rate this viewer pays instead of the title's normal rate. */
export function applyViewerCustomPrice(
  normalRateMinor: number,
  pricing: ViewerCustomPricing | null,
  currency: string,
): number {
  if (!pricing || !(normalRateMinor > 0)) return normalRateMinor;
  if (pricing.mode === "percent") return roundRate((normalRateMinor * pricing.percent) / 100);
  return pricing.currency === currency ? pricing.ratePerMinuteMinor : normalRateMinor;
}
