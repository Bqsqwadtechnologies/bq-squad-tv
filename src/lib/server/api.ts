// Shared request-handling helpers for the BQ SQWAD TV API routes:
// bearer authentication, input validation, consistent error responses,
// server-side age calculation, and wallet document access.

import { z } from "zod";
import { ApiError, Firestore, getFirebaseProjectId } from "./firebase-admin";
import { requireAppCheck } from "./firebase-app-check";
import { verifyFirebaseIdToken, type VerifiedUser } from "./firebase-auth";
import { assertAccountActive } from "./account-status";
import { assertAuthenticationSessionActive } from "./auth-session-revocation";
import { currencyForCountry } from "./currency";
import { generateErrorRef, getFriendlyErrorMessage } from "./friendly-errors";

/**
 * A short, non-sensitive label for why the database or Google sign-in failed
 * (quota, billing, permission, …), so the owner can tell the cause without logs.
 * Never includes the provider's own message.
 */
export function backendFailureCause(error: ApiError): string | undefined {
  if (
    error.code !== "FIRESTORE_ERROR" &&
    error.code !== "GOOGLE_AUTH_FAILED" &&
    error.code !== "FIREBASE_NOT_CONFIGURED"
  )
    return undefined;
  if (error.code === "FIREBASE_NOT_CONFIGURED") return "service_account_missing";
  const raw = error.message.toLowerCase();
  if (/quota|resource_exhausted|exhausted|rate limit/.test(raw)) return "quota_exceeded";
  if (/billing/.test(raw)) return "billing_disabled";
  if (/has not been used|is disabled|api.*disabled|service_disabled/.test(raw))
    return "api_disabled";
  if (/permission|denied|unauthori[sz]ed|forbidden/.test(raw)) return "permission_denied";
  if (/invalid_grant|invalid jwt|signature|expired|invalid_client|account not found/.test(raw))
    return "service_account_invalid";
  if (/database .*not exist|not_found|not found/.test(raw)) return "database_not_found";
  if (/deadline|unavailable|timeout|timed out/.test(raw)) return "unavailable";
  if (error.code === "GOOGLE_AUTH_FAILED") return "google_auth_failed";
  return "other";
}

export function errorBody(error: unknown): Response {
  const ref = generateErrorRef();
  if (error instanceof ApiError) {
    const message = getFriendlyErrorMessage(error.code, error.message);
    const details = error.details && typeof error.details === "object" ? error.details : {};
    const cause = backendFailureCause(error);
    if (cause) console.error("Backend failure", ref, error.code, cause, error.message);
    return Response.json(
      { code: error.code, message, error: message, ref, ...(cause ? { cause } : {}), ...details },
      { status: error.status },
    );
  }
  if (error instanceof z.ZodError) {
    const message = getFriendlyErrorMessage("INVALID_REQUEST", "Invalid request.");
    const issues = error.issues.map((issue) => {
      const field = issue.path.join(".");
      return field ? `${field}: ${issue.message}` : issue.message;
    });
    return Response.json(
      {
        code: "INVALID_REQUEST",
        message,
        error: message,
        ref,
        issues,
      },
      { status: 400 },
    );
  }
  console.error("Unhandled API error", ref, error);
  const message = getFriendlyErrorMessage("INTERNAL", "Something went wrong on our end.");
  return Response.json({ code: "INTERNAL", message, error: message, ref }, { status: 500 });
}

const PROFILE_CACHE_TTL_MS = 30_000;
const PROFILE_CACHE_MAX = 2_000;
const profileCache = new Map<
  string,
  {
    expiresAt: number;
    value?: Record<string, unknown> | null;
    pending?: Promise<Record<string, unknown> | null>;
  }
>();

async function cachedProfile(uid: string): Promise<Record<string, unknown> | null> {
  const now = Date.now();
  const hit = profileCache.get(uid);
  if (hit?.pending) return hit.pending;
  if (hit && hit.expiresAt > now && "value" in hit) return hit.value ?? null;
  if (profileCache.size >= PROFILE_CACHE_MAX) {
    for (const [key, entry] of profileCache) {
      if (!entry.pending && entry.expiresAt <= now) profileCache.delete(key);
    }
    while (profileCache.size >= PROFILE_CACHE_MAX) {
      const oldest = profileCache.keys().next().value;
      if (oldest === undefined) break;
      profileCache.delete(oldest);
    }
  }
  const pending = Firestore.create()
    .then((fs) => fs.getDoc("users/" + uid))
    .then(
      (value) => {
        profileCache.set(uid, { expiresAt: Date.now() + PROFILE_CACHE_TTL_MS, value });
        return value;
      },
      (error: unknown) => {
        profileCache.delete(uid);
        throw error;
      },
    );
  profileCache.set(uid, { expiresAt: 0, pending });
  return pending;
}

/** Forget a cached profile right after this server changes it (sign-out-all, suspension). */
export function invalidateCachedProfile(uid: string): void {
  profileCache.delete(uid);
}

export async function requireUser(request: Request): Promise<VerifiedUser> {
  await requireAppCheck(request);
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    throw new ApiError(401, "UNAUTHENTICATED", "A Firebase sign-in token is required.");
  }
  const user = await verifyFirebaseIdToken(
    authorization.slice("Bearer ".length),
    getFirebaseProjectId(),
  );
  // The profile is re-read at most every 30 seconds per server instance, so suspension,
  // deletion and app-level email verification still take effect within half a minute
  // while a viewer's repeated requests (heartbeats, page loads) do not each cost a read.
  const profile = await cachedProfile(user.uid);
  assertAccountActive(profile);
  assertAuthenticationSessionActive(profile, user.authTime);

  // Brevo OTP verification is accepted only while bound to the exact current
  // Firebase email. Firebase token signature and UID remain authoritative.
  const storedEmail =
    typeof profile?.["email"] === "string" ? (profile["email"] as string).trim().toLowerCase() : "";
  const verifiedEmail = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  if (
    !user.emailVerified &&
    user.email &&
    profile?.["appEmailVerified"] === true &&
    storedEmail === verifiedEmail
  ) {
    return { ...user, emailVerified: true };
  }
  return user;
}

export async function parseBody<S extends z.ZodTypeAny>(
  request: Request,
  schema: S,
): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "Request body must be valid JSON.");
  }
  return schema.parse(raw);
}

/** Age in whole years, always computed on the server from the stored date of birth. */
export function ageInYears(dateOfBirthIso: string, now: Date = new Date()): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirthIso)) {
    throw new ApiError(400, "INVALID_REQUEST", "dateOfBirth must be a valid YYYY-MM-DD date.");
  }
  const dob = new Date(`${dateOfBirthIso}T00:00:00Z`);
  if (
    Number.isNaN(dob.getTime()) ||
    dob.toISOString().slice(0, 10) !== dateOfBirthIso ||
    dob.getTime() > Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  ) {
    throw new ApiError(
      400,
      "INVALID_REQUEST",
      "dateOfBirth must be a real date that is not in the future.",
    );
  }
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - dob.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < dob.getUTCDate())) age -= 1;

  if (age > 120) {
    throw new ApiError(
      400,
      "DATE_OF_BIRTH_INVALID",
      "dateOfBirth must be a valid date within the last 120 years.",
    );
  }
  return age;
}

export function validateAccountAge(dateOfBirthIso: string, now: Date = new Date()): number {
  const age = ageInYears(dateOfBirthIso, now);
  if (age < 13) {
    throw new ApiError(
      400,
      "AGE_BELOW_MINIMUM",
      "You must be at least 13 years old to hold an account.",
    );
  }
  return age;
}

export type UserProfile = {
  profileComplete: boolean;
  adultEligible: boolean;
  isUnder18: boolean;
  kidsSafeMode: boolean;
  roleTags: string[];
  countryCode: string;
};

export async function getUserProfile(fs: Firestore, uid: string): Promise<UserProfile> {
  return userProfileFromDoc(await fs.getDoc(`users/${uid}`));
}

/** Parse an already-read `users/{uid}` document, so callers holding it skip a second read. */
export function userProfileFromDoc(doc: Record<string, unknown> | null): UserProfile {
  let dateOfBirthVerifiedAdult = false;
  let isUnder18 = false;
  if (typeof doc?.["dateOfBirth"] === "string") {
    try {
      const computedAge = ageInYears(doc["dateOfBirth"] as string);
      dateOfBirthVerifiedAdult = computedAge >= 18;
      isUnder18 = computedAge < 18;
    } catch {
      // Corrupt or legacy profile dates must never grant adult access.
      dateOfBirthVerifiedAdult = false;
      isUnder18 = true;
    }
  }
  const adultEligible =
    doc?.["adultEligible"] === true &&
    doc?.["adultAgeVerified"] === true &&
    doc?.["adultIdentityVerified"] === true &&
    dateOfBirthVerifiedAdult;
  const kidsSafeMode = isUnder18 || doc?.["kidsSafeMode"] === true || doc?.["isKids"] === true;

  return {
    profileComplete: doc?.["profileComplete"] === true,
    adultEligible: isUnder18 ? false : adultEligible,
    isUnder18,
    kidsSafeMode,
    roleTags: Array.isArray(doc?.["roleTags"]) ? (doc["roleTags"] as string[]) : [],
    countryCode:
      typeof doc?.["countryCode"] === "string"
        ? (doc["countryCode"] as string).trim().toUpperCase()
        : "",
  };
}

/**
 * Ads rated 18 show to viewers who confirmed their age when they registered: a signed-in,
 * completed profile whose date of birth makes them 18 or older, and not a kids profile.
 * (Adult-only titles keep the stricter `adultEligible` check.)
 */
export function adultForAds(doc: Record<string, unknown> | null): boolean {
  if (!doc || typeof doc["dateOfBirth"] !== "string") return false;
  const profile = userProfileFromDoc(doc);
  if (profile.adultEligible) return true;
  if (profile.isUnder18 || profile.kidsSafeMode || !profile.profileComplete) return false;
  if (doc["childProfile"] === true || doc["childMode"] === true || doc["profileType"] === "child")
    return false;
  try {
    return ageInYears(doc["dateOfBirth"] as string) >= 18;
  } catch {
    return false;
  }
}

export function requireAdultForContent(profile: UserProfile, adultOnly: unknown): void {
  if (adultOnly === true && !profile.adultEligible) {
    throw new ApiError(403, "AGE_RESTRICTED", "This content is restricted to adult viewers.");
  }
}

export type WalletState = {
  balanceMinor: number;
  currency: string;
  dailySpendLimitMinor: number | null;
  spentTodayMinor: number;
  spentDate: string | null;
  monthlyBudgetMinor?: number | null;
  lowBalanceAlertMinor?: number | null;
  pendingDailySpendLimitMinor?: number | null;
  pendingDailySpendLimitEffectiveAt?: string | null;
};

export async function getWallet(fs: Firestore, uid: string): Promise<WalletState> {
  const doc = await fs.getDoc(`wallets/${uid}`);
  const profile = typeof doc?.["currency"] === "string" ? null : await fs.getDoc(`users/${uid}`);
  const today = new Date().toISOString().slice(0, 10);
  const spentDate = typeof doc?.["spentDate"] === "string" ? (doc["spentDate"] as string) : null;
  return {
    balanceMinor: typeof doc?.["balanceMinor"] === "number" ? (doc["balanceMinor"] as number) : 0,
    currency:
      typeof doc?.["currency"] === "string"
        ? (doc["currency"] as string)
        : currencyForCountry(profile?.["countryCode"]),
    dailySpendLimitMinor:
      typeof doc?.["dailySpendLimitMinor"] === "number"
        ? (doc["dailySpendLimitMinor"] as number)
        : null,
    spentTodayMinor:
      spentDate === today && typeof doc?.["spentTodayMinor"] === "number"
        ? (doc["spentTodayMinor"] as number)
        : 0,
    spentDate,
    monthlyBudgetMinor:
      typeof doc?.["monthlyBudgetMinor"] === "number"
        ? (doc["monthlyBudgetMinor"] as number)
        : null,
    lowBalanceAlertMinor:
      typeof doc?.["lowBalanceAlertMinor"] === "number"
        ? (doc["lowBalanceAlertMinor"] as number)
        : null,
    pendingDailySpendLimitMinor:
      typeof doc?.["pendingDailySpendLimitMinor"] === "number"
        ? (doc["pendingDailySpendLimitMinor"] as number)
        : null,
    pendingDailySpendLimitEffectiveAt:
      typeof doc?.["pendingDailySpendLimitEffectiveAt"] === "string"
        ? (doc["pendingDailySpendLimitEffectiveAt"] as string)
        : null,
  };
}
