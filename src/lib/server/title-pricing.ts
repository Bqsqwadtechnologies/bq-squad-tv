import { ApiError } from "./firebase-admin";
import {
  allCountryCodes,
  countriesForCurrency,
  currencyForCountry,
  knownCurrencies,
  minorUnitDigits,
  normalizeCountryCode,
} from "./currency";
import {
  DEFAULT_EXCHANGE_RATES,
  applyRoundingRule,
  roundRate,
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

/** One country's per-minute price, in the currency its viewers' wallets are charged in. */
export type CountryRate = {
  country: string;
  currency: string;
  ratePerMinuteMinor: number;
  ratePerMinute: number;
  /** True when the owner typed this country's price instead of using the converted one. */
  custom: boolean;
};

export type TitlePricing = {
  pricingMode: TitlePricingMode;
  basePricePerMinuteUsdMinor: number;
  ratePerMinuteByCurrency: Record<string, number>;
  ratePerMinuteByCountry: Record<string, number>;
  regions: RegionalRate[];
  /** Every country, so owners can review and edit each one's price. */
  countries: CountryRate[];
};

/** Largest accepted base price: $50.00 per minute. */
export const MAX_BASE_PRICE_USD_MINOR = 5_000;
/** Smallest accepted paid price: $0.00000001 per minute (0.000001 US cents). */
export const MIN_BASE_PRICE_USD_MINOR = 0.000001;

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
    return { minor: Math.max(0, roundRate(rule.fixedRatePerMinuteMinor ?? 0)), fixed: true };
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
  // Keep up to eight decimals of the smallest unit; a paid title is never accidentally free.
  return { minor: Math.max(MIN_BASE_PRICE_USD_MINOR, roundRate(minor)), fixed: false };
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

/** Base price in US cents per minute; up to eight decimals of a cent (e.g. 0.0125 = $0.000125). */
export function parseBasePriceUsdMinor(value: unknown): number {
  const cents = typeof value === "number" && Number.isFinite(value) ? roundRate(value) : NaN;
  if (!(cents >= MIN_BASE_PRICE_USD_MINOR) || cents > MAX_BASE_PRICE_USD_MINOR) {
    throw new ApiError(
      400,
      "INVALID_PRICE",
      "Enter a price per minute between $0.00000001 and $50.00, or choose Free.",
    );
  }
  return cents;
}

/** Converts a price typed in normal money (e.g. 0.0005 dollars) to the smallest unit. */
export function majorToRateMinor(major: number, currency: string): number {
  return roundRate(major * 10 ** minorUnitDigits(currency));
}

/**
 * Applies the owner's hand-typed prices on top of the converted ones.
 * `currencyOverrides` set a whole currency; `countryOverrides` set one country,
 * both in normal money of the currency that country is charged in.
 */
export function applyTitlePriceOverrides(
  pricing: TitlePricing,
  currencyOverrides: Record<string, number> = {},
  countryOverrides: Record<string, number> = {},
): {
  currencyOverridesMinor: Record<string, number>;
  countryOverridesMinor: Record<string, number>;
  /** The applied prices as typed, in normal money, so editors can show them again. */
  currencyOverridesMajor: Record<string, number>;
  countryOverridesMajor: Record<string, number>;
} {
  const currencyOverridesMinor: Record<string, number> = {};
  const countryOverridesMinor: Record<string, number> = {};
  const currencyOverridesMajor: Record<string, number> = {};
  const countryOverridesMajor: Record<string, number> = {};
  const result = {
    currencyOverridesMinor,
    countryOverridesMinor,
    currencyOverridesMajor,
    countryOverridesMajor,
  };
  if (pricing.pricingMode === "free") return result;
  for (const [currency, major] of Object.entries(currencyOverrides)) {
    if (!/^[A-Z]{3}$/.test(currency) || typeof major !== "number" || !Number.isFinite(major))
      continue;
    const minor = majorToRateMinor(major, currency);
    if (!(minor > 0) || !(currency in pricing.ratePerMinuteByCurrency)) continue;
    currencyOverridesMinor[currency] = minor;
    currencyOverridesMajor[currency] = major;
    pricing.ratePerMinuteByCurrency[currency] = minor;
    const region = pricing.regions.find((r) => r.currency === currency);
    if (region) {
      region.ratePerMinuteMinor = minor;
      region.ratePerMinute = minor / 10 ** minorUnitDigits(currency);
      region.fixed = true;
    }
    for (const entry of pricing.countries) {
      if (entry.currency !== currency) continue;
      entry.ratePerMinuteMinor = minor;
      entry.ratePerMinute = minor / 10 ** minorUnitDigits(currency);
      pricing.ratePerMinuteByCountry[entry.country] = minor;
    }
  }
  for (const [rawCountry, major] of Object.entries(countryOverrides)) {
    const country = normalizeCountryCode(rawCountry);
    if (!country || typeof major !== "number" || !Number.isFinite(major)) continue;
    const currency = currencyForCountry(country);
    const minor = majorToRateMinor(major, currency);
    if (!(minor > 0)) continue;
    countryOverridesMinor[country] = minor;
    countryOverridesMajor[country] = major;
    pricing.ratePerMinuteByCountry[country] = minor;
    const entry = pricing.countries.find((c) => c.country === country);
    if (entry) {
      entry.ratePerMinuteMinor = minor;
      entry.ratePerMinute = minor / 10 ** minorUnitDigits(currency);
      entry.custom = true;
    }
  }
  return result;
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

  // Every country gets a price in the currency its viewers are charged in, using that
  // country's own rule when it has one in the same currency.
  const countries: CountryRate[] = [];
  for (const country of allCountryCodes()) {
    const currency = currencyForCountry(country);
    let minor: number | undefined = mode === "free" ? 0 : ratePerMinuteByCurrency[currency];
    const rule = rules[country];
    if (
      mode === "per_minute" &&
      rule &&
      rule.enabled !== false &&
      (rule.currency || "").toUpperCase() === currency
    ) {
      const exchangeRate = rule.exchangeRateToUsd ?? rates[currency];
      if (exchangeRate !== undefined || rule.mode === "fixed") {
        minor = convert(basePriceUsdMinor, currency, exchangeRate ?? 1, rule).minor;
      }
    }
    if (minor === undefined) continue;
    ratePerMinuteByCountry[country] = minor;
    countries.push({
      country,
      currency,
      ratePerMinuteMinor: minor,
      ratePerMinute: minor / 10 ** minorUnitDigits(currency),
      custom: false,
    });
  }

  return {
    pricingMode: mode,
    basePricePerMinuteUsdMinor: mode === "free" ? 0 : basePriceUsdMinor,
    ratePerMinuteByCurrency,
    ratePerMinuteByCountry,
    regions,
    countries,
  };
}
