/**
 * BQ SQWAD Ads accounts, deposits, website checks and signed view tokens.
 *
 * - `adAccounts/{uid}` holds the advertiser's ads balance (separate from the viewing
 *   wallet), their business details and BQ SQWAD's verification decision.
 * - Deposits go through the existing Paystack checkout with `paymentType: "ads_deposit"`
 *   and are credited exactly once, in the same transaction as the payment record.
 * - View tokens are HMAC-signed by the server when an ad is served, so a view can only
 *   be counted for an ad the server really showed to that viewer, in that country.
 */
import { ApiError, encodeFields, type Firestore } from "@/lib/server/firebase-admin";
import { currencyForCountry, isSupportedPaystackCurrency } from "@/lib/server/currency";
import { AD_ACCOUNTS, AD_LEDGER, isUrlSafe } from "@/lib/server/self-serve-ads";

export type AdAccountStatus = "PENDING_VERIFICATION" | "VERIFIED" | "REJECTED" | "SUSPENDED";

export type BusinessDetails = {
  accountType: "individual" | "business";
  businessName: string;
  contactName: string;
  contactEmail: string;
  phone: string;
  address: string;
  city: string;
  country: string;
  websiteUrl: string;
  privacyPolicyUrl: string;
  termsUrl: string;
  socialUrl: string | null;
  registrationNumber: string | null;
  taxId: string | null;
  idDocumentUrl: string | null;
  businessDocumentUrl: string | null;
  arconRegistrationNumber: string | null;
};

export function accountView(uid: string, doc: Record<string, unknown> | null) {
  if (!doc) return null;
  const str = (key: string) => (typeof doc[key] === "string" ? (doc[key] as string) : null);
  return {
    uid,
    status: (str("status") ?? "PENDING_VERIFICATION") as AdAccountStatus,
    kind: str("kind") ?? "advertiser",
    currency: str("currency") ?? "NGN",
    balanceMinor: typeof doc["balanceMinor"] === "number" ? (doc["balanceMinor"] as number) : 0,
    totalDepositedMinor:
      typeof doc["totalDepositedMinor"] === "number" ? (doc["totalDepositedMinor"] as number) : 0,
    business: (doc["business"] ?? null) as BusinessDetails | null,
    verificationCode: str("verificationCode"),
    websiteCheck: (doc["websiteCheck"] ?? null) as WebsiteCheck | null,
    reviewNote: str("reviewNote"),
    createdAt: str("createdAt"),
    verifiedAt: str("verifiedAt"),
    email: str("email"),
  };
}

export type WebsiteCheck = {
  checkedAt: string;
  websiteReachable: boolean;
  codeFound: boolean;
  privacyReachable: boolean;
  termsReachable: boolean;
  notes: string[];
};

function newVerificationCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return "bqsqwad-ads-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The ads account always keeps money in the advertiser's own country currency. */
export function accountCurrencyForCountry(country: string): string {
  return country ? currencyForCountry(country) || "USD" : "USD";
}

/** The currency Paystack is asked to charge first; others are converted to naira. */
export function depositChargeCurrencies(accountCurrency: string): string[] {
  return isSupportedPaystackCurrency(accountCurrency) && accountCurrency !== "NGN"
    ? [accountCurrency, "NGN"]
    : ["NGN"];
}

/**
 * Creates the ads account the first time the person places an ad, or updates their
 * business details while the account is not yet verified. Verified details are locked.
 */
export async function upsertAdAccount(
  fs: Firestore,
  input: {
    uid: string;
    email: string | null;
    country: string;
    business: BusinessDetails | null;
    kind: "advertiser" | "producer";
    /** The person's viewer-wallet currency; ads are charged in it when set. */
    currency?: string | null;
  },
): Promise<{ created: boolean }> {
  const path = `${AD_ACCOUNTS}/${input.uid}`;
  return fs.transact<{ created: boolean }>([path], async ([existing]) => {
    const now = new Date().toISOString();
    if (existing) {
      if (!input.business) return { result: { created: false }, writes: [] };
      if (existing["status"] === "VERIFIED" && existing["business"]) {
        throw new ApiError(
          409,
          "AD_ACCOUNT_LOCKED",
          "Your business details are verified and locked. Contact BQ SQWAD support to change them.",
        );
      }
      if (existing["status"] === "SUSPENDED") {
        throw new ApiError(
          403,
          "AD_ACCOUNT_BLOCKED",
          "Your ads account is suspended. Contact BQ SQWAD support.",
        );
      }
      const fields = {
        business: input.business,
        // Changed details always go back to BQ SQWAD for checking.
        status: "PENDING_VERIFICATION",
        websiteCheck: null,
        updatedAt: now,
      };
      return {
        result: { created: false },
        writes: [
          {
            update: { name: fs.docName(path), fields: encodeFields(fields) },
            updateMask: { fieldPaths: Object.keys(fields) },
          },
        ],
      };
    }
    const account = {
      uid: input.uid,
      email: input.email,
      kind: input.kind,
      status: "PENDING_VERIFICATION",
      currency:
        input.currency && /^[A-Z]{3}$/.test(input.currency)
          ? input.currency
          : accountCurrencyForCountry(input.country),
      country: input.country || null,
      balanceMinor: 0,
      totalDepositedMinor: 0,
      business: input.business,
      verificationCode: newVerificationCode(),
      websiteCheck: null,
      createdAt: now,
      updatedAt: now,
    };
    return {
      result: { created: true },
      writes: [
        {
          update: { name: fs.docName(path), fields: encodeFields(account) },
          currentDocument: { exists: false },
        },
      ],
    };
  });
}

/** Credits a verified Paystack ads deposit to the ads account exactly once. */
export async function creditAdsDeposit(
  fs: Firestore,
  input: { reference: string; uid: string; amountMinor: number; currency: string },
): Promise<{ credited: boolean; balanceMinor: number }> {
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(input.reference)) {
    throw new ApiError(400, "PAYMENT_REFERENCE_INVALID", "The payment reference is invalid.");
  }
  const paymentPath = "payments/paystack_" + input.reference;
  const accountPath = `${AD_ACCOUNTS}/${input.uid}`;
  const ledgerPath = `${AD_LEDGER}/deposit_${input.reference}`;
  return fs.transact<{ credited: boolean; balanceMinor: number }>(
    [paymentPath, accountPath, ledgerPath],
    async ([payment, account, ledger]) => {
      const balance =
        typeof account?.["balanceMinor"] === "number" ? (account["balanceMinor"] as number) : 0;
      if (
        !payment ||
        payment["paymentType"] !== "ads_deposit" ||
        payment["uid"] !== input.uid ||
        payment["provider"] !== "paystack" ||
        payment["amountMinor"] !== input.amountMinor ||
        payment["currency"] !== input.currency
      ) {
        throw new ApiError(
          409,
          "PAYMENT_RECORD_MISMATCH",
          "The verified transaction does not match its payment record.",
        );
      }
      if (ledger || payment["status"] === "credited") {
        return { result: { credited: false, balanceMinor: balance }, writes: [] };
      }
      if (payment["status"] !== "pending" && payment["status"] !== "initializing") {
        throw new ApiError(
          409,
          "PAYMENT_NOT_CREDITABLE",
          "This payment is not in a creditable state.",
        );
      }
      if (!account) throw new ApiError(409, "AD_ACCOUNT_MISSING", "The ads account was not found.");
      const creditMinor = payment["creditMinor"];
      if (
        typeof creditMinor !== "number" ||
        !Number.isSafeInteger(creditMinor) ||
        creditMinor < 1
      ) {
        throw new ApiError(409, "PAYMENT_RECORD_MISMATCH", "The deposit amount is invalid.");
      }
      if (payment["accountCurrency"] !== account["currency"]) {
        throw new ApiError(
          409,
          "AD_CURRENCY_CHANGED",
          "Your ads account currency changed after this deposit started.",
        );
      }
      const next = balance + creditMinor;
      const total =
        (typeof account["totalDepositedMinor"] === "number"
          ? (account["totalDepositedMinor"] as number)
          : 0) + creditMinor;
      const now = new Date().toISOString();
      return {
        result: { credited: true, balanceMinor: next },
        writes: [
          {
            update: {
              name: fs.docName(accountPath),
              fields: encodeFields({
                balanceMinor: next,
                totalDepositedMinor: total,
                lastDepositAt: now,
                updatedAt: now,
              }),
            },
            updateMask: {
              fieldPaths: ["balanceMinor", "totalDepositedMinor", "lastDepositAt", "updatedAt"],
            },
          },
          {
            update: {
              name: fs.docName(paymentPath),
              fields: encodeFields({ status: "credited", creditedAt: now }),
            },
            updateMask: { fieldPaths: ["status", "creditedAt"] },
          },
          {
            update: {
              name: fs.docName(ledgerPath),
              fields: encodeFields({
                uid: input.uid,
                kind: "deposit",
                description: "Ads account deposit (Paystack)",
                amountMinor: creditMinor,
                currency: account["currency"],
                providerCurrency: input.currency,
                providerAmountMinor: input.amountMinor,
                reference: input.reference,
                createdAt: now,
              }),
            },
            currentDocument: { exists: false },
          },
        ],
      };
    },
  );
}

async function reachable(url: string, signal: AbortSignal): Promise<{ ok: boolean; body: string }> {
  if (!isUrlSafe(url)) return { ok: false, body: "" };
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(current, {
      redirect: "manual",
      signal,
      headers: { "user-agent": "BQSQWAD-Ads-Verification/1.0 (+https://tv.bqsqwad.com/advertise)" },
    });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      if (!next) return { ok: false, body: "" };
      current = new URL(next, current).toString();
      if (!isUrlSafe(current)) return { ok: false, body: "" };
      continue;
    }
    if (!response.ok) return { ok: false, body: "" };
    const reader = response.body?.getReader();
    let text = "";
    if (reader) {
      const decoder = new TextDecoder();
      while (text.length < 400_000) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      await reader.cancel().catch(() => undefined);
    }
    return { ok: true, body: text };
  }
  return { ok: false, body: "" };
}

/**
 * Opens the advertiser's website, privacy policy and terms pages and looks for their
 * verification code on the home page or at /.well-known/bqsqwad-ads.txt. It helps the
 * reviewer; the final decision is always a person's.
 */
export async function checkAdvertiserWebsite(
  business: BusinessDetails,
  code: string,
): Promise<WebsiteCheck> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  const notes: string[] = [];
  const safe = async (url: string) => {
    try {
      return await reachable(url, controller.signal);
    } catch {
      return { ok: false, body: "" };
    }
  };
  try {
    const [site, privacy, terms] = await Promise.all([
      safe(business.websiteUrl),
      safe(business.privacyPolicyUrl),
      safe(business.termsUrl),
    ]);
    let codeFound = site.body.includes(code);
    if (!codeFound && site.ok) {
      const wellKnown = await safe(
        new URL("/.well-known/bqsqwad-ads.txt", business.websiteUrl).toString(),
      );
      codeFound = wellKnown.ok && wellKnown.body.includes(code);
    }
    if (!site.ok) notes.push("The website did not open.");
    if (!codeFound) notes.push("The verification code was not found on the website.");
    if (!privacy.ok) notes.push("The privacy policy page did not open.");
    if (!terms.ok) notes.push("The terms page did not open.");
    const sameHost = (a: string, b: string) => {
      try {
        const host = (value: string) => new URL(value).hostname.replace(/^www\./, "");
        return host(a) === host(b);
      } catch {
        return false;
      }
    };
    if (!sameHost(business.websiteUrl, business.privacyPolicyUrl))
      notes.push("The privacy policy is on a different website.");
    if (!sameHost(business.websiteUrl, business.termsUrl))
      notes.push("The terms page is on a different website.");
    return {
      checkedAt: new Date().toISOString(),
      websiteReachable: site.ok,
      codeFound,
      privacyReachable: privacy.ok,
      termsReachable: terms.ok,
      notes,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---- Viewer identity and signed view tokens ----

const encoder = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromB64url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
}

function signingSecret(): string {
  const secret =
    process.env["ADS_VIEW_SIGNING_SECRET"] || process.env["STREAMING_HMAC_SECRET"] || "";
  if (secret.length < 32) {
    throw new ApiError(503, "ADS_SIGNING_NOT_CONFIGURED", "Ad view counting is not configured.");
  }
  return secret;
}

async function hmac(data: string, secret = signingSecret()): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode("bqsqwad-ads:" + secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}

/** Signed-in viewers are their uid; signed-out viewers are a private hash of their connection. */
export async function viewerKeyFor(
  request: Request,
  uid: string | null,
  secret?: string,
): Promise<string> {
  if (uid) return uid;
  const ip =
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const agent = (request.headers.get("user-agent") ?? "").slice(0, 200);
  const digest = await hmac(`viewer|${ip}|${agent}`, secret);
  return "anon_" + b64url(digest).slice(0, 24);
}

export type ViewClaims = {
  c: string; // campaign id
  v: string; // viewer key
  k: string; // viewer country
  s: string; // slot
  p: "web" | "android";
  t: number; // issued at (ms)
};

export async function signViewToken(claims: ViewClaims, secret?: string): Promise<string> {
  const payload = b64url(encoder.encode(JSON.stringify(claims)));
  return payload + "." + b64url(await hmac("view|" + payload, secret));
}

/** A view token is good from one second after the ad was served until 30 minutes later. */
export async function verifyViewToken(
  token: string,
  now = Date.now(),
  secret?: string,
): Promise<ViewClaims> {
  const invalid = () =>
    new ApiError(400, "AD_VIEW_TOKEN_INVALID", "This ad view could not be confirmed.");
  const [payload, signature] = token.split(".");
  if (
    !payload ||
    !signature ||
    !/^[A-Za-z0-9_-]+$/.test(payload) ||
    !/^[A-Za-z0-9_-]+$/.test(signature)
  )
    throw invalid();
  const expected = await hmac("view|" + payload, secret);
  const given = fromB64url(signature);
  if (given.length !== expected.length) throw invalid();
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given[i]! ^ expected[i]!;
  if (diff !== 0) throw invalid();
  let claims: ViewClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as ViewClaims;
  } catch {
    throw invalid();
  }
  if (typeof claims.t !== "number" || now - claims.t < 1_000 || now - claims.t > 30 * 60_000) {
    throw new ApiError(
      400,
      "AD_VIEW_TOKEN_EXPIRED",
      "This ad view is too early or too late to count.",
    );
  }
  return claims;
}

/**
 * Zillionaire top-up: adds money to one advertiser's ads account without a
 * Paystack payment (bank transfer received, promotion credit, goodwill). The
 * amount is in the ads account's own currency. `requestId` makes the credit
 * idempotent, so a double click or retry never credits twice.
 */
export async function adminCreditAdsAccount(
  fs: Firestore,
  input: {
    uid: string;
    amountMinor: number;
    reason: string;
    requestId: string;
    actorUid: string;
    actorEmail: string | null;
  },
): Promise<{ credited: boolean; balanceMinor: number; currency: string }> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1) {
    throw new ApiError(400, "AD_CREDIT_AMOUNT_INVALID", "Enter an amount greater than zero.");
  }
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(input.requestId)) {
    throw new ApiError(400, "AD_CREDIT_REQUEST_INVALID", "The request identifier is invalid.");
  }
  const accountPath = `${AD_ACCOUNTS}/${input.uid}`;
  const ledgerPath = `${AD_LEDGER}/admin_credit_${input.requestId}`;
  return fs.transact<{ credited: boolean; balanceMinor: number; currency: string }>(
    [accountPath, ledgerPath],
    async ([account, ledger]) => {
      if (!account) {
        throw new ApiError(404, "AD_ACCOUNT_NOT_FOUND", "This ads account was not found.");
      }
      const currency =
        typeof account["currency"] === "string" ? (account["currency"] as string) : "NGN";
      const balance =
        typeof account["balanceMinor"] === "number" ? (account["balanceMinor"] as number) : 0;
      if (ledger)
        return { result: { credited: false, balanceMinor: balance, currency }, writes: [] };
      const next = balance + input.amountMinor;
      if (!Number.isSafeInteger(next)) {
        throw new ApiError(
          400,
          "AD_BALANCE_LIMIT",
          "The balance would exceed the supported amount.",
        );
      }
      const total =
        (typeof account["totalDepositedMinor"] === "number"
          ? (account["totalDepositedMinor"] as number)
          : 0) + input.amountMinor;
      const now = new Date().toISOString();
      return {
        result: { credited: true, balanceMinor: next, currency },
        writes: [
          {
            update: {
              name: fs.docName(accountPath),
              fields: encodeFields({
                balanceMinor: next,
                totalDepositedMinor: total,
                lastDepositAt: now,
                updatedAt: now,
              }),
            },
            updateMask: {
              fieldPaths: ["balanceMinor", "totalDepositedMinor", "lastDepositAt", "updatedAt"],
            },
          },
          {
            update: {
              name: fs.docName(ledgerPath),
              fields: encodeFields({
                uid: input.uid,
                kind: "admin_credit",
                description: `Added by BQ SQWAD — ${input.reason}`,
                amountMinor: input.amountMinor,
                currency,
                reference: `admin_credit_${input.requestId}`,
                actorUid: input.actorUid,
                actorEmail: input.actorEmail,
                createdAt: now,
              }),
            },
            currentDocument: { exists: false },
          },
        ],
      };
    },
  );
}
