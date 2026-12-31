import { ApiError, encodeFields, type Firestore, type FirestoreWrite } from "./firebase-admin";
import { currencyForCountry, minorUnitDigits, normalizeCountryCode } from "./currency";
import { detectCountryFromRequest, headerCountryFromRequest } from "./country-detection";
import { DEFAULT_EXCHANGE_RATES, getPricingConfig, type PricingConfig } from "./pricing";
import { pricingRates, type UsdRates } from "./live-title-rate";
import { liveSessionLeases } from "./session-limits";

/** A new country takes over after this many days in a row of IP sightings (travel detection). */
export const RESIDENCY_DAYS = 3;
/** How many calendar days of sightings are kept for support and audit views. */
const HISTORY_DAYS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Longest break between sightings that still counts as being in the country "straight". */
const MAX_GAP_DAYS = 2;

export type CountryResidency = {
  confirmedCountry: string | null;
  confirmedAt: string | null;
  candidateCountry: string | null;
  candidateSince: string | null;
  lastSeenCountry: string | null;
  lastSeenAt: string | null;
  /** Last 10 calendar days (UTC) → country seen that day, newest wins. */
  dailyCountries: Record<string, string>;
};

export function emptyResidency(): CountryResidency {
  return {
    confirmedCountry: null,
    confirmedAt: null,
    candidateCountry: null,
    candidateSince: null,
    lastSeenCountry: null,
    lastSeenAt: null,
    dailyCountries: {},
  };
}

export function parseResidency(raw: unknown): CountryResidency {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyResidency();
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const daily: Record<string, string> = {};
  if (r["dailyCountries"] && typeof r["dailyCountries"] === "object") {
    for (const [day, country] of Object.entries(r["dailyCountries"] as Record<string, unknown>)) {
      const code = normalizeCountryCode(country);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && code) daily[day] = code;
    }
  }
  return {
    confirmedCountry: normalizeCountryCode(r["confirmedCountry"]),
    confirmedAt: str(r["confirmedAt"]),
    candidateCountry: normalizeCountryCode(r["candidateCountry"]),
    candidateSince: str(r["candidateSince"]),
    lastSeenCountry: normalizeCountryCode(r["lastSeenCountry"]),
    lastSeenAt: str(r["lastSeenAt"]),
    dailyCountries: daily,
  };
}

/**
 * Pure residency step. The first sighting sets the account country straight away (new and
 * existing accounts). After that, a different country must be the only country seen for
 * RESIDENCY_DAYS days in a row (sightings no more than MAX_GAP_DAYS apart) before it replaces
 * the account country; any sighting of another country, or a long gap, restarts the count.
 */
export function advanceResidency(
  previous: CountryResidency,
  detectedRaw: unknown,
  nowMs = Date.now(),
): { next: CountryResidency; changed: boolean; switched: boolean } {
  const detected = normalizeCountryCode(detectedRaw);
  if (!detected) return { next: previous, changed: false, switched: false };
  const nowIso = new Date(nowMs).toISOString();
  const day = nowIso.slice(0, 10);
  const daily: Record<string, string> = { ...previous.dailyCountries, [day]: detected };
  const keepAfter = new Date(nowMs - HISTORY_DAYS * DAY_MS).toISOString().slice(0, 10);
  for (const key of Object.keys(daily)) if (key < keepAfter) delete daily[key];
  const next: CountryResidency = {
    ...previous,
    lastSeenCountry: detected,
    lastSeenAt: nowIso,
    dailyCountries: daily,
  };
  let switched = false;
  if (!previous.confirmedCountry) {
    next.confirmedCountry = detected;
    next.confirmedAt = nowIso;
    next.candidateCountry = null;
    next.candidateSince = null;
    switched = true;
  } else if (detected === previous.confirmedCountry) {
    next.candidateCountry = null;
    next.candidateSince = null;
  } else {
    // The new country must be seen steadily: a gap of more than MAX_GAP_DAYS without any
    // sighting (or any sighting of another country) restarts the residency count.
    const lastSeen = previous.lastSeenAt ? Date.parse(previous.lastSeenAt) : NaN;
    const gapTooLong = !Number.isFinite(lastSeen) || nowMs - lastSeen > MAX_GAP_DAYS * DAY_MS;
    if (
      previous.candidateCountry !== detected ||
      !previous.candidateSince ||
      previous.lastSeenCountry !== detected ||
      gapTooLong
    ) {
      next.candidateCountry = detected;
      next.candidateSince = nowIso;
    }
    const since = Date.parse(next.candidateSince ?? nowIso);
    if (Number.isFinite(since) && nowMs - since >= RESIDENCY_DAYS * DAY_MS) {
      next.confirmedCountry = detected;
      next.confirmedAt = nowIso;
      next.candidateCountry = null;
      next.candidateSince = null;
      switched = true;
    }
  }
  const lastSeenMs = previous.lastSeenAt ? Date.parse(previous.lastSeenAt) : NaN;
  const changed =
    switched ||
    previous.lastSeenCountry !== detected ||
    previous.candidateCountry !== next.candidateCountry ||
    previous.dailyCountries[day] !== detected ||
    !Number.isFinite(lastSeenMs) ||
    nowMs - lastSeenMs > 60 * 60_000;
  return { next, changed, switched };
}

// Country calling codes for the account's verified phone number. Codes shared by several
// countries (such as +1) are left out on purpose: they cannot identify a home country.
const DIAL_CODE_COUNTRY: Readonly<Record<string, string>> = {
  "234": "NG",
  "233": "GH",
  "254": "KE",
  "27": "ZA",
  "256": "UG",
  "255": "TZ",
  "250": "RW",
  "251": "ET",
  "237": "CM",
  "225": "CI",
  "221": "SN",
  "229": "BJ",
  "228": "TG",
  "226": "BF",
  "223": "ML",
  "227": "NE",
  "232": "SL",
  "231": "LR",
  "220": "GM",
  "260": "ZM",
  "263": "ZW",
  "265": "MW",
  "258": "MZ",
  "20": "EG",
  "212": "MA",
  "44": "GB",
  "353": "IE",
  "49": "DE",
  "33": "FR",
  "34": "ES",
  "39": "IT",
  "31": "NL",
  "91": "IN",
  "971": "AE",
  "966": "SA",
  "61": "AU",
  "55": "BR",
};

/** Home country from the account's phone number (for example +234… → NG), when it is clear. */
export function phoneCountryFromProfile(profile: Record<string, unknown> | null): string | null {
  const raw = profile?.["phone"] ?? profile?.["phoneNumber"];
  if (typeof raw !== "string") return null;
  const compact = raw.replace(/[\s()-]/g, "");
  const digits = compact.startsWith("+")
    ? compact.slice(1)
    : compact.startsWith("00")
      ? compact.slice(2)
      : "";
  if (!/^\d{7,15}$/.test(digits)) return null;
  for (const length of [3, 2]) {
    const country = DIAL_CODE_COUNTRY[digits.slice(0, length)];
    if (country) return country;
  }
  return null;
}

export type AccountCountry = {
  countryCode: string | null;
  currency: string;
  source: "test_override" | "residency" | "profile" | "ip" | "unknown";
  detectedCountry: string | null;
  pendingCountry: string | null;
  pendingDaysRemaining: number | null;
};

function describe(
  profile: Record<string, unknown> | null,
  detected: string | null,
): AccountCountry {
  const override = normalizeCountryCode(profile?.["countryTestOverride"]);
  if (override) {
    return {
      countryCode: override,
      currency: currencyForCountry(override),
      source: "test_override",
      detectedCountry: detected,
      pendingCountry: null,
      pendingDaysRemaining: null,
    };
  }
  const residency = parseResidency(profile?.["countryResidency"]);
  // Respect the country already saved on the profile (e.g. "NG") before falling back to
  // the detected IP country, so existing Nigerian accounts never drop to USD when the
  // request carries no usable geolocation.
  const legacyCountry = normalizeCountryCode(profile?.["countryCode"]);
  const phoneCountry = phoneCountryFromProfile(profile);
  const country = residency.confirmedCountry ?? legacyCountry ?? phoneCountry ?? detected;
  let remaining: number | null = null;
  if (residency.candidateCountry && residency.candidateSince) {
    const elapsed = Date.now() - Date.parse(residency.candidateSince);
    remaining = Math.max(0, Math.ceil((RESIDENCY_DAYS * DAY_MS - elapsed) / DAY_MS));
  }
  return {
    countryCode: country,
    currency: currencyForCountry(country),
    source: residency.confirmedCountry
      ? "residency"
      : legacyCountry || phoneCountry
        ? "profile"
        : detected
          ? "ip"
          : "unknown",
    detectedCountry: detected,
    pendingCountry: residency.candidateCountry,
    pendingDaysRemaining: remaining,
  };
}

/**
 * Profile fields for setting or removing an owner-assigned test country.
 *
 * Setting a test country used to overwrite `countryCode` for good, so choosing "AUTO" later
 * left the account stuck in the test country (wrong catalogue, wrong currency and titles that
 * would not play there). The real country is now kept aside and put back on "AUTO".
 */
export function testCountryProfileFields(
  profile: Record<string, unknown> | null,
  nextCountry: string | null,
): Record<string, unknown> {
  const hadOverride = normalizeCountryCode(profile?.["countryTestOverride"]) !== null;
  if (nextCountry) {
    const realCountry = hadOverride
      ? normalizeCountryCode(profile?.["countryCodeBeforeOverride"])
      : normalizeCountryCode(profile?.["countryCode"]);
    return {
      countryTestOverride: nextCountry,
      countryCodeBeforeOverride: realCountry,
      countryCode: nextCountry,
      preferredCurrency: currencyForCountry(nextCountry),
      countryDetectionSource: "owner_test_override",
    };
  }
  if (!hadOverride) return { countryTestOverride: null };
  const residency = parseResidency(profile?.["countryResidency"]);
  const restored =
    residency.confirmedCountry ??
    normalizeCountryCode(profile?.["countryCodeBeforeOverride"]) ??
    phoneCountryFromProfile(profile);
  return {
    countryTestOverride: null,
    countryCodeBeforeOverride: null,
    countryCode: restored,
    preferredCurrency: restored ? currencyForCountry(restored) : null,
    countryDetectionSource: restored ? "restored_after_test_override" : null,
  };
}

/** Cheap, read-only account country for catalogue and playback checks (no network calls). */
export function accountCountryFromProfile(
  profile: Record<string, unknown> | null,
  request: Request,
): string | null {
  return describe(profile, headerCountryFromRequest(request)).countryCode;
}

/** Records today's IP sighting, applies the 3-day rule and returns the account country. */
export async function resolveAccountCountry(
  fs: Firestore,
  uid: string,
  request: Request,
  existingProfile?: Record<string, unknown> | null,
): Promise<AccountCountry> {
  const profile = existingProfile !== undefined ? existingProfile : await fs.getDoc("users/" + uid);
  const detected = await detectCountryFromRequest(request);
  if (normalizeCountryCode(profile?.["countryTestOverride"])) return describe(profile, detected);
  const parsed = parseResidency(profile?.["countryResidency"]);
  // A VPN exit country must never become the account country. The account's saved country,
  // then its phone number's country, anchors the account before the first IP sighting
  // counts, so a Nigerian account browsing through a US VPN stays Nigerian (and in NGN).
  const phoneCountry = phoneCountryFromProfile(profile);
  const anchor = normalizeCountryCode(profile?.["countryCode"]) ?? phoneCountry;
  const previous: CountryResidency =
    !parsed.confirmedCountry && anchor
      ? { ...parsed, confirmedCountry: anchor, confirmedAt: new Date().toISOString() }
      : parsed;
  const advanced = advanceResidency(previous, detected);
  const { next } = advanced;
  const { changed } = advanced;
  // Travel is followed: once a different country has been seen steadily for RESIDENCY_DAYS
  // days the account (and its wallet currency) moves there, whatever the phone number says.
  // A short VPN hop never lasts long enough to switch the account.
  const updatedProfile = { ...(profile ?? {}), countryResidency: next };
  if (changed) {
    const fields: Record<string, unknown> = {
      countryResidency: next,
      updatedAt: new Date().toISOString(),
    };
    if (next.confirmedCountry) {
      fields["countryCode"] = next.confirmedCountry;
      fields["preferredCurrency"] = currencyForCountry(next.confirmedCountry);
      fields["countryDetectionSource"] = "ip_residency";
      fields["countryDetectedAt"] = next.confirmedAt;
    }
    await fs.setDoc("users/" + uid, fields, { merge: true }).catch((error) => {
      console.warn("[residency] Could not save country sighting", String(error).slice(0, 120));
    });
  }
  return describe(updatedProfile, detected);
}

let liveRatesCache: { rates: Record<string, number>; expiresAt: number } | null = null;

async function liveUsdRates(): Promise<Record<string, number>> {
  if (liveRatesCache && liveRatesCache.expiresAt > Date.now()) return liveRatesCache.rates;
  try {
    const response = await fetch("https://open.er-api.com/v6/latest/USD", {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(4500),
      cache: "no-store",
    });
    if (!response.ok) return {};
    const payload = (await response.json()) as { result?: string; rates?: Record<string, unknown> };
    if (payload.result !== "success" || !payload.rates) return {};
    const rates: Record<string, number> = {};
    for (const [code, raw] of Object.entries(payload.rates)) {
      if (/^[A-Z]{3}$/.test(code) && typeof raw === "number" && Number.isFinite(raw) && raw > 0)
        rates[code] = raw;
    }
    liveRatesCache = { rates, expiresAt: Date.now() + 3 * 60 * 60_000 };
    return rates;
  } catch {
    return {};
  }
}

/** Rates per 1 USD: owner-configured rates win, then today's market rate. */
export async function usdRates(
  fs: Firestore,
  currencies: string[],
): Promise<Record<string, number>> {
  let configured: Record<string, number> = {};
  try {
    const pricing = (await getPricingConfig(fs)) as unknown as Record<string, unknown>;
    const raw = pricing["exchangeRates"];
    if (raw && typeof raw === "object" && !Array.isArray(raw))
      configured = raw as Record<string, number>;
  } catch {
    configured = {};
  }
  // Only rates the owner set explicitly (not the built-in defaults) override the market rate.
  const explicit: Record<string, number> = {};
  for (const [code, value] of Object.entries(configured)) {
    if (DEFAULT_EXCHANGE_RATES[code] !== value) explicit[code] = value;
  }
  // Moving real money between currencies never uses the built-in fallback table: those numbers
  // can be months old. Without today's market rate (or one the owner set) the move waits and
  // is retried on the next visit, so nobody gains or loses from a stale rate.
  const rates: Record<string, number> = {
    ...(await liveUsdRates()),
    ...explicit,
  };
  if (!currencies.every((code) => typeof rates[code] === "number" && rates[code] > 0))
    throw new ApiError(503, "FX_RATE_UNAVAILABLE", "An exchange rate is not available right now.");
  return rates;
}

export function convertMinor(
  amountMinor: number,
  from: string,
  to: string,
  rates: Record<string, number>,
): number {
  if (from === to) return amountMinor;
  const fromRate = rates[from];
  const toRate = rates[to];
  if (!fromRate || !toRate || fromRate <= 0 || toRate <= 0)
    throw new ApiError(503, "FX_RATE_UNAVAILABLE", "An exchange rate is not available right now.");
  const major = amountMinor / 10 ** minorUnitDigits(from);
  const converted = (major / fromRate) * toRate;
  return Math.round(converted * 10 ** minorUnitDigits(to));
}

export type WalletAlignment =
  | { status: "aligned"; currency: string }
  | { status: "converted"; from: string; to: string; balanceMinor: number }
  | {
      status: "deferred";
      reason: "holds" | "active_session" | "pending_payment" | "fx_unavailable";
    };

/**
 * Moves the wallet into the account country's currency, converting the balance at the current
 * rate. Waits while money is in flight (holds, a live session or an unfinished top-up) so
 * nothing is charged or credited in the wrong currency.
 */
export async function alignWalletCurrency(
  fs: Firestore,
  uid: string,
  targetCurrency: string,
): Promise<WalletAlignment> {
  const walletPath = "wallets/" + uid;
  const wallet = await fs.getDoc(walletPath);
  if (!wallet) {
    await fs.setDoc(
      walletPath,
      {
        balanceMinor: 0,
        currency: targetCurrency,
        dailySpendLimitMinor: null,
        spentTodayMinor: 0,
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
    return { status: "aligned", currency: targetCurrency };
  }
  const current = typeof wallet["currency"] === "string" ? wallet["currency"] : "USD";
  if (current === targetCurrency) return { status: "aligned", currency: current };
  const held = ["heldMinor", "heldBalanceMinor", "holdsMinor"].reduce(
    (sum, key) => sum + (typeof wallet[key] === "number" ? (wallet[key] as number) : 0),
    0,
  );
  if (held > 0) return { status: "deferred", reason: "holds" };
  const activeSessions = await fs.getDoc("activeSessions/" + uid).catch(() => null);
  if (Object.keys(liveSessionLeases(activeSessions?.["sessions"], Date.now())).length > 0)
    return { status: "deferred", reason: "active_session" };
  const pending = await fs
    .query("payments", {
      filters: [{ field: "uid", op: "EQUAL", value: uid }],
      limit: 50,
    })
    .catch(() => null);
  if (pending === null) return { status: "deferred", reason: "pending_payment" };
  const recentCutoff = Date.now() - 6 * 60 * 60_000;
  if (
    pending.some(
      (payment) =>
        ["pending", "initializing"].includes(String(payment["status"])) &&
        Date.parse(String(payment["createdAt"] ?? "")) > recentCutoff,
    )
  )
    return { status: "deferred", reason: "pending_payment" };
  // Earlier website top-ups could credit a naira amount into a dollar wallet unchanged
  // (₦200 paid → 200 "dollars"). That part of the balance is already in the target currency,
  // so it is moved across as-is instead of being converted a second time.
  const miscreditedMinor = pending
    .filter(
      (payment) =>
        payment["status"] === "credited" &&
        payment["currency"] === targetCurrency &&
        (payment["walletCurrency"] ?? current) === current &&
        payment["currency"] !== current &&
        typeof payment["creditMinor"] === "number" &&
        payment["creditMinor"] === payment["amountMinor"] &&
        payment["miscreditCorrectedAt"] === undefined,
    )
    .reduce((sum, payment) => sum + (payment["creditMinor"] as number), 0);
  let rates: Record<string, number>;
  try {
    rates = await usdRates(fs, [current, targetCurrency]);
  } catch {
    return { status: "deferred", reason: "fx_unavailable" };
  }
  const nowIso = new Date().toISOString();
  const result = await fs.transact<WalletAlignment>([walletPath], (docs) => {
    const live = docs[0] ?? {};
    const liveCurrency = typeof live["currency"] === "string" ? live["currency"] : "USD";
    if (liveCurrency === targetCurrency)
      return { result: { status: "aligned", currency: liveCurrency }, writes: [] };
    const balance = typeof live["balanceMinor"] === "number" ? (live["balanceMinor"] as number) : 0;
    const carried = liveCurrency === current ? Math.min(Math.max(0, miscreditedMinor), balance) : 0;
    const convertedBalance =
      carried + convertMinor(balance - carried, liveCurrency, targetCurrency, rates);
    const conv = (key: string) =>
      typeof live[key] === "number"
        ? convertMinor(live[key] as number, liveCurrency, targetCurrency, rates)
        : null;
    const fields: Record<string, unknown> = {
      balanceMinor: convertedBalance,
      currency: targetCurrency,
      previousCurrency: liveCurrency,
      currencyConvertedAt: nowIso,
      currencyConversionRate: rates[targetCurrency]! / rates[liveCurrency]!,
      spentTodayMinor: conv("spentTodayMinor") ?? 0,
      dailySpendLimitMinor: conv("dailySpendLimitMinor"),
      monthlyBudgetMinor: conv("monthlyBudgetMinor"),
      lowBalanceAlertMinor: conv("lowBalanceAlertMinor"),
      updatedAt: nowIso,
    };
    const ledgerId = "ledger/fx_" + uid.slice(0, 60) + "_" + Date.now();
    const writes: FirestoreWrite[] = [
      {
        update: { name: fs.docName(walletPath), fields: encodeFields(fields) },
        updateMask: { fieldPaths: Object.keys(fields) },
      },
      {
        update: {
          name: fs.docName(ledgerId),
          fields: encodeFields({
            uid,
            kind: "currency_conversion",
            description:
              "Wallet moved from " + liveCurrency + " to " + targetCurrency + " (your country)",
            amountMinor: convertedBalance,
            currency: targetCurrency,
            previousAmountMinor: balance,
            previousCurrency: liveCurrency,
            carriedWithoutConversionMinor: carried,
            createdAt: nowIso,
          }),
        },
        currentDocument: { exists: false },
      },
    ];
    return {
      result: {
        status: "converted",
        from: liveCurrency,
        to: targetCurrency,
        balanceMinor: convertedBalance,
      },
      writes,
    };
  });
  return result;
}

/** Account country for region and pricing checks: test country, else 3-day IP country. */
export async function viewerCountryFor(
  fs: Firestore,
  uid: string | null | undefined,
  request: Request,
  profile?: Record<string, unknown> | null,
): Promise<string> {
  if (!uid) return headerCountryFromRequest(request) ?? "";
  const doc = profile !== undefined ? profile : await fs.getDoc("users/" + uid).catch(() => null);
  return accountCountryFromProfile(doc, request) ?? "";
}

/**
 * Exchange rates for showing and charging per-minute prices: today's market rate when it
 * can be read (cached for 3 hours), the owner's own rates on top, else the built-in table.
 */
export async function priceRates(pricing: PricingConfig): Promise<UsdRates> {
  const live = await liveUsdRates().catch(() => ({}));
  return pricingRates(pricing, live);
}
