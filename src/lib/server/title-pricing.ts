import { ApiError } from "./firebase-admin";
import { countriesForCurrency, knownCurrencies, minorUnitDigits } from "./currency";
import {
  DEFAULT_EXCHANGE_RATES,
  applyRoundingRule,
  type CountryPricingRule,
  type PricingConfig,
} from "./pricing";

/**
 * Title pricing set at approval time.
 *
 * The owner picks ONE number: the price per minute in US dollars (or Free).
 * Every currency the platform settles in gets its own per-minute rate, converted
 * with the configured exchange rates and adjusted by that region's country rule
 * (e.g. +20% for GB, -40% for NG). Playback reads `ratePerMinuteByCurrency`
 * for the viewer's wallet currency, so the price is always per minute watched.
 */
export type TitlePricingMode = "free" | "per_minute";

export type RegionalRate = {
  currency: string;
  countries: string[];
  /** Price per minute in the currency's smallest unit (cents, kobo, …). */
  ratePerMinuteMinor: number;
  /** Price per minute in normal money, e.g. 0.05 for 5 cents. */
  ratePerMinute: number;
  /** Region adjustment applied on top of the converted US price, in percent. */
  adjustmentPercent: number;
  fixed: boolean;
};

export type TitlePricing = {
  pricingMode: TitlePricingMode;
  basePricePerMinuteUsdMinor: number;
  ratePerMinuteByCurrency: Record<string, number>;
  ratePerMinuteByCountry: Record<string, number>;
  regions: RegionalRate[];
};

/** Largest accepted base price: $50.00 per minute. */
export const MAX_BASE_PRICE_USD_MINOR = 5_000;

function ruleAdjustmentPercent(rule: CountryPricingRule | undefined): number {
  if (!rule || rule.enabled === false) return 0;
  if (rule.mode === "percent_adjustment") return rule.adjustmentPercent ?? 0;
  if (rule.mode === "automatic") return ((rule.multiplier ?? 1) - 1) * 100;
  return 0;
}

function convert(
  baseUsdMinor: number,
  currency: string,
  exchangeRate: number,
  rule: CountryPricingRule | undefined,
): { minor: number; fixed: boolean } {
  if (rule && rule.enabled !== false && rule.mode === "fixed") {
    return { minor: Math.max(0, Math.round(rule.fixedRatePerMinuteMinor ?? 0)), fixed: true };
  }
  const digits = minorUnitDigits(currency);
  // USD cents -> dollars -> local money -> local smallest unit.
  let amount = (baseUsdMinor / 100) * exchangeRate * 10 ** digits;
  amount *= 1 + ruleAdjustmentPercent(rule) / 100;
  let minor = applyRoundingRule(amount, rule?.roundingRule);
  if (rule && typeof rule.minimumRateMinor === "number")
    minor = Math.max(rule.minimumRateMinor, minor);
  if (rule && typeof rule.maximumRateMinor === "number")
    minor = Math.min(rule.maximumRateMinor, minor);
  // A paid title is never accidentally free in a cheaper region.
  return { minor: Math.max(1, Math.round(minor)), fixed: false };
}

/** Picks the country rule that represents a currency (NG for NGN, GB for GBP, …). */
function representativeRule(
  currency: string,
  countries: string[],
  rules: Record<string, CountryPricingRule>,
): CountryPricingRule | undefined {
  const home = currency.slice(0, 2);
  const candidates = [home, ...countries, ...Object.keys(rules).sort()];
  for (const code of candidates) {
    const rule = rules[code];
    if (rule && rule.enabled !== false && (rule.currency || "").toUpperCase() === currency)
      return rule;
  }
  return undefined;
}

export function parseBasePriceUsdMinor(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_BASE_PRICE_USD_MINOR
  ) {
    throw new ApiError(
      400,
      "INVALID_PRICE",
      "Enter a price per minute between $0.01 and $50.00, or choose Free.",
    );
  }
  return value;
}

export function buildTitlePricing(
  mode: TitlePricingMode,
  basePriceUsdMinor: number,
  config: Pick<PricingConfig, "exchangeRates" | "countryRules">,
): TitlePricing {
  const rates: Record<string, number> = {
    ...DEFAULT_EXCHANGE_RATES,
    ...(config.exchangeRates || {}),
  };
  const rules = config.countryRules || {};
  const currencies = [
    ...new Set([
      ...knownCurrencies(),
      ...Object.keys(rates),
      ...Object.values(rules).map((r) => (r.currency || "").toUpperCase()),
    ]),
  ]
    .filter((c) => /^[A-Z]{3}$/.test(c))
    .sort();

  const ratePerMinuteByCurrency: Record<string, number> = {};
  const ratePerMinuteByCountry: Record<string, number> = {};
  const regions: RegionalRate[] = [];

  for (const currency of currencies) {
    const countries = countriesForCurrency(currency);
    const rule = representativeRule(currency, countries, rules);
    const exchangeRate = rule?.exchangeRateToUsd ?? rates[currency];
    let minor = 0;
    let fixed = false;
    if (mode === "per_minute") {
      if (exchangeRate === undefined && !(rule && rule.mode === "fixed")) continue; // no way to price it safely
      const converted = convert(basePriceUsdMinor, currency, exchangeRate ?? 1, rule);
      minor = converted.minor;
      fixed = converted.fixed;
    }
    ratePerMinuteByCurrency[currency] = minor;
    regions.push({
      currency,
      countries,
      ratePerMinuteMinor: minor,
      ratePerMinute: minor / 10 ** minorUnitDigits(currency),
      adjustmentPercent:
        mode === "per_minute" ? Math.round(ruleAdjustmentPercent(rule) * 100) / 100 : 0,
      fixed,
    });
  }

  for (const [country, rule] of Object.entries(rules)) {
    if (!/^[A-Z]{2}$/.test(country) || rule.enabled === false) continue;
    const currency = (rule.currency || "").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) continue;
    if (mode === "free") {
      ratePerMinuteByCountry[country] = 0;
      continue;
    }
    const exchangeRate = rule.exchangeRateToUsd ?? rates[currency];
    if (exchangeRate === undefined && rule.mode !== "fixed") continue;
    ratePerMinuteByCountry[country] = convert(
      basePriceUsdMinor,
      currency,
      exchangeRate ?? 1,
      rule,
    ).minor;
  }

  return {
    pricingMode: mode,
    basePricePerMinuteUsdMinor: mode === "free" ? 0 : basePriceUsdMinor,
    ratePerMinuteByCurrency,
    ratePerMinuteByCountry,
    regions,
  };
}
