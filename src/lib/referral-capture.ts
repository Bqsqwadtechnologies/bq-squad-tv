const STORAGE_KEY = "bq_referral_code";
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;

export function normalizeInviteCode(value: string | null | undefined): string | null {
  if (!value) return null;
  const code = value.trim().toUpperCase().replace(/[\s-]/g, "");
  return CODE_PATTERN.test(code) ? code : null;
}

/** Remember an invite code from a `?ref=CODE` link so it can be applied after sign-up. */
export function captureInviteCodeFromUrl(search: string): void {
  try {
    const code = normalizeInviteCode(new URLSearchParams(search).get("ref"));
    if (!code) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, savedAt: Date.now() }));
  } catch {
    // Storage can be unavailable in private browsing; the code can still be typed in.
  }
}

export function readStoredInviteCode(): string | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { code?: string; savedAt?: number };
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return normalizeInviteCode(parsed.code);
  } catch {
    return null;
  }
}

export function clearStoredInviteCode(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
