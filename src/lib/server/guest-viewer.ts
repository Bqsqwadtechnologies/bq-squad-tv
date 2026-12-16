import { ApiError, type Firestore, type FirestoreWrite } from "./firebase-admin";
import { requireUser } from "./api";

/**
 * Signed-out ("guest") viewers can watch FREE titles. They have no account, wallet or
 * comments. A guest playback session is owned by a pseudonymous id derived from the
 * visitor's IP address and browser, which is also used for rate limits, concurrent-session
 * limits and unique-view counting. Paid playback always needs a signed-in account.
 */

const GUEST_PREFIX = "guest_";

export function clientIpFrom(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown"
  );
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Pseudonymous id for a signed-out visitor (hash of IP + user agent; nothing raw is stored). */
export async function guestUidFor(request: Request): Promise<string> {
  const ua = (request.headers.get("user-agent") ?? "").slice(0, 400);
  return GUEST_PREFIX + (await sha256Hex("guest-viewer:v1|" + clientIpFrom(request) + "|" + ua)).slice(0, 40);
}

export function isGuestUid(uid: unknown): boolean {
  return typeof uid === "string" && uid.startsWith(GUEST_PREFIX);
}

export function hasBearerToken(request: Request): boolean {
  return (request.headers.get("authorization") ?? "").startsWith("Bearer ");
}

export const SIGN_IN_FOR_PAID_PLAYBACK = () =>
  new ApiError(401, "SIGN_IN_REQUIRED", "Sign in to watch this title. Free titles play without an account.");

/**
 * Who is controlling a playback session (heartbeat, end, refresh, recover).
 * Signed-in requests are verified as before. Requests without a bearer token are only
 * accepted for free guest sessions; possession of the random session id (and, for
 * heartbeats, the signed lease token) is what proves ownership.
 */
export async function resolveSessionViewer(
  request: Request,
  fs: Pick<Firestore, "getDoc">,
  sessionId: string,
): Promise<{ uid: string; guest: boolean }> {
  if (hasBearerToken(request)) {
    const user = await requireUser(request);
    return { uid: user.uid, guest: false };
  }
  const session = /^[A-Za-z0-9_-]{1,100}$/.test(sessionId)
    ? await fs.getDoc("sessions/" + sessionId)
    : null;
  if (
    session &&
    session["guest"] === true &&
    session["paidPlayback"] === false &&
    isGuestUid(session["uid"])
  ) {
    return { uid: String(session["uid"]), guest: true };
  }
  // Anything other than a free guest session keeps the normal signed-in requirement.
  const user = await requireUser(request);
  return { uid: user.uid, guest: false };
}

/** Guests have no wallet: drop wallet and wallet-hold writes from a playback transaction. */
export function withoutGuestWalletWrites(
  writes: FirestoreWrite[],
  guest: boolean,
  docNames: string[],
): FirestoreWrite[] {
  if (!guest) return writes;
  const blocked = new Set(docNames);
  return writes.filter((write) => !("update" in write) || !blocked.has(write.update.name));
}
