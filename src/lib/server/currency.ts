import { ApiError } from "./firebase-admin";

export const DEFAULT_CURRENCY = "USD";

/** ISO 3166-1 alpha-2 country to ISO 4217 settlement currency. */
const COUNTRY_CURRENCY: Readonly<Record<string, string>> = {
  NG: "NGN",
  GH: "GHS",
  KE: "KES",
  ZA: "ZAR",
  US: "USD",
  GB: "GBP",
  CA: "CAD",
  AU: "AUD",
  NZ: "NZD",
  IN: "INR",
  JP: "JPY",
  KR: "KRW",
  SG: "SGD",
  HK: "HKD",
  AE: "AED",
  SA: "SAR",
  EG: "EGP",
  RW: "RWF",
  CI: "XOF",
  SN: "XOF",
  BJ: "XOF",
  BF: "XOF",
  ML: "XOF",
  NE: "XOF",
  TG: "XOF",
  GW: "XOF",
  CM: "XAF",
  GA: "XAF",
  CG: "XAF",
  TD: "XAF",
  CF: "XAF",
  GQ: "XAF",
  DE: "EUR",
  FR: "EUR",
  ES: "EUR",
  IT: "EUR",
  NL: "EUR",
  BE: "EUR",
  IE: "EUR",
  PT: "EUR",
  AT: "EUR",
  FI: "EUR",
  GR: "EUR",
  CY: "EUR",
  MT: "EUR",
  LU: "EUR",
  EE: "EUR",
  LV: "EUR",
  LT: "EUR",
  SK: "EUR",
  SI: "EUR",
  HR: "EUR",
  MX: "MXN",
  BR: "BRL",
  AR: "ARS",
  CL: "CLP",
  CO: "COP",
  PE: "PEN",
  TR: "TRY",
  CH: "CHF",
  SE: "SEK",
  NO: "NOK",
  DK: "DKK",
  PL: "PLN",
  CZ: "CZK",
  HU: "HUF",
  RO: "RON",
  BG: "BGN",
  ID: "IDR",
  MY: "MYR",
  TH: "THB",
  PH: "PHP",
  VN: "VND",
  PK: "PKR",
  BD: "BDT",
  LK: "LKR",
  IL: "ILS",
  QA: "QAR",
  KW: "KWD",
  BH: "BHD",
  OM: "OMR",
  JO: "JOD",
  MA: "MAD",
  TN: "TND",
  ET: "ETB",
  UG: "UGX",
  TZ: "TZS",
  ZM: "ZMW",
  ZW: "ZWL",
  MU: "MUR",
};

/**
 * Every country and territory (ISO 3166-1 alpha-2, plus XK for Kosovo), so owners can
 * price each one. Countries without their own wallet currency above settle in USD.
 */
export const ALL_COUNTRY_CODES: readonly string[] = [
  "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT",
  "AU", "AW", "AX", "AZ", "BA", "BB", "BD", "BE", "BF", "BG", "BH", "BI",
  "BJ", "BL", "BM", "BN", "BO", "BQ", "BR", "BS", "BT", "BV", "BW", "BY",
  "BZ", "CA", "CC", "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN",
  "CO", "CR", "CU", "CV", "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM",
  "DO", "DZ", "EC", "EE", "EG", "EH", "ER", "ES", "ET", "FI", "FJ", "FK",
  "FM", "FO", "FR", "GA", "GB", "GD", "GE", "GF", "GG", "GH", "GI", "GL",
  "GM", "GN", "GP", "GQ", "GR", "GS", "GT", "GU", "GW", "GY", "HK", "HM",
  "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM", "IN", "IO", "IQ", "IR",
  "IS", "IT", "JE", "JM", "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN",
  "KP", "KR", "KW", "KY", "KZ", "LA", "LB", "LC", "LI", "LK", "LR", "LS",
  "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF", "MG", "MH", "MK",
  "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT", "MU", "MV", "MW",
  "MX", "MY", "MZ", "NA", "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP",
  "NR", "NU", "NZ", "OM", "PA", "PE", "PF", "PG", "PH", "PK", "PL", "PM",
  "PN", "PR", "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW",
  "SA", "SB", "SC", "SD", "SE", "SG", "SH", "SI", "SJ", "SK", "SL", "SM",
  "SN", "SO", "SR", "SS", "ST", "SV", "SX", "SY", "SZ", "TC", "TD", "TF",
  "TG", "TH", "TJ", "TK", "TL", "TM", "TN", "TO", "TR", "TT", "TV", "TW",
  "TZ", "UA", "UG", "UM", "US", "UY", "UZ", "VA", "VC", "VE", "VG", "VI",
  "VN", "VU", "WF", "WS", "XK", "YE", "YT", "ZA", "ZM", "ZW",
];

/** Every country code an owner can price, including any extra codes in the settlement map. */
export function allCountryCodes(): string[] {
  return [...new Set([...ALL_COUNTRY_CODES, ...Object.keys(COUNTRY_CURRENCY)])].sort();
}

const ZERO_DECIMAL = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

/** Every settlement currency a supported country can use. */
export function knownCurrencies(): string[] {
  return [...new Set([DEFAULT_CURRENCY, ...Object.values(COUNTRY_CURRENCY)])].sort();
}

/** Countries that settle in the given currency. */
export function countriesForCurrency(currency: string): string[] {
  return Object.entries(COUNTRY_CURRENCY)
    .filter(([, value]) => value === currency)
    .map(([country]) => country)
    .sort();
}

export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

export function currencyForCountry(countryCode: unknown): string {
  const country = normalizeCountryCode(countryCode);
  return country ? (COUNTRY_CURRENCY[country] ?? DEFAULT_CURRENCY) : DEFAULT_CURRENCY;
}

export function minorUnitDigits(currency: string): number {
  if (!/^[A-Z]{3}$/.test(currency))
    throw new ApiError(400, "CURRENCY_INVALID", "Currency must be a three-letter ISO 4217 code.");
  if (ZERO_DECIMAL.has(currency)) return 0;
  if (THREE_DECIMAL.has(currency)) return 3;
  return 2;
}

export function minorUnitName(currency: string): string {
  const digits = minorUnitDigits(currency);
  return digits === 0 ? "major unit" : digits === 3 ? "minor unit (1/1000)" : "minor unit (1/100)";
}

export function isSupportedPaystackCurrency(currency: string): boolean {
  return ["NGN", "GHS", "ZAR", "KES", "USD", "XOF"].includes(currency);
}

export function requireCurrency(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) {
    throw new ApiError(400, "CURRENCY_INVALID", "A valid ISO 4217 currency code is required.");
  }
  return value;
}
