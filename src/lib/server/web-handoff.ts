import { ApiError, type Firestore } from "./firebase-admin";

/** Website areas the app may open already signed in. Anything else falls back to the home page. */
const ALLOWED_PREFIXES = ["/producer", "/provider", "/zillionaire", "/account", "/kyc"];

export const HANDOFF_TTL_MS = 2 * 60 * 1000;

export function safeHandoffPath(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//")) return "/";
  if (next.includes("\\") || [...next].some((ch) => ch.charCodeAt(0) < 32)) return "/";
  const pathOnly = next.split(/[?#]/)[0] ?? "/";
  const allowed = ALLOWED_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(prefix + "/"),
  );
  return allowed ? next.slice(0, 512) : "/";
}

export async function hashHandoffCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function newHandoffCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Creates a one-time code for this account, valid for two minutes. Only its hash is stored. */
export async function createHandoff(
  fs: Firestore,
  uid: string,
  next: unknown,
  now = Date.now(),
): Promise<{ code: string; next: string; expiresAt: string }> {
  const code = newHandoffCode();
  const path = safeHandoffPath(next);
  const expiresAt = new Date(now + HANDOFF_TTL_MS).toISOString();
  await fs.createDoc(`webHandoffs/${await hashHandoffCode(code)}`, {
    uid,
    next: path,
    createdAt: new Date(now).toISOString(),
    expiresAt,
  });
  return { code, next: path, expiresAt };
}

/** Uses up a code. A code works once, and only before it expires. */
export async function redeemHandoff(
  fs: Firestore,
  code: string,
  now = Date.now(),
): Promise<{ uid: string; next: string }> {
  if (!/^[0-9a-f]{64}$/.test(code)) {
    throw new ApiError(400, "HANDOFF_INVALID", "This sign-in link is not valid.");
  }
  const path = `webHandoffs/${await hashHandoffCode(code)}`;
  return fs.transact([path], ([doc]) => {
    if (!doc || typeof doc["uid"] !== "string") {
      throw new ApiError(410, "HANDOFF_USED", "This sign-in link has already been used.");
    }
    const expiresAt = Date.parse(String(doc["expiresAt"] ?? ""));
    if (!Number.isFinite(expiresAt) || expiresAt < now) {
      throw new ApiError(410, "HANDOFF_EXPIRED", "This sign-in link has expired.");
    }
    return {
      result: { uid: doc["uid"] as string, next: safeHandoffPath(doc["next"]) },
      writes: [{ delete: fs.docName(path) }],
    };
  });
}
