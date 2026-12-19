import { firebaseApiKey } from "../firebase-config";
import { verifyFirebaseIdToken } from "./firebase-auth";
import {
  ApiError,
  Firestore,
  encodeFields,
  getFirebaseProjectId,
  type FirestoreWrite,
} from "./firebase-admin";

export const WEB_REFRESH_COOKIE = "__Host-bq_sqwad_refresh";
/** Signed in until 15 days without using the site; every visit pushes it forward again. */
const COOKIE_MAX_AGE_SECONDS = 15 * 24 * 60 * 60;

export type RefreshedFirebaseSession = {
  idToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  uid: string;
};

export async function refreshFirebaseWebSession(
  refreshToken: string,
): Promise<RefreshedFirebaseSession> {
  if (!refreshToken || refreshToken.length > 4096) {
    throw new ApiError(401, "WEB_SESSION_INVALID", "Your web session has expired. Sign in again.");
  }
  let response: Response;
  try {
    response = await fetch(`https://securetoken.googleapis.com/v1/token?key=${firebaseApiKey}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    });
  } catch {
    throw new ApiError(
      502,
      "WEB_SESSION_REFRESH_FAILED",
      "Could not refresh your sign-in session.",
    );
  }
  const result = (await response.json()) as {
    id_token?: string;
    refresh_token?: string;
    expires_in?: string;
    user_id?: string;
  };
  if (!response.ok || !result.id_token || !result.refresh_token || !result.user_id) {
    throw new ApiError(401, "WEB_SESSION_INVALID", "Your web session has expired. Sign in again.");
  }
  const verified = await verifyFirebaseIdToken(result.id_token, getFirebaseProjectId());
  if (verified.uid !== result.user_id) {
    throw new ApiError(401, "WEB_SESSION_INVALID", "Your web session could not be verified.");
  }
  const expiresInSeconds = Number(result.expires_in);
  return {
    idToken: result.id_token,
    refreshToken: result.refresh_token,
    expiresInSeconds:
      Number.isFinite(expiresInSeconds) && expiresInSeconds > 0 ? expiresInSeconds : 3600,
    uid: verified.uid,
  };
}

export function readWebRefreshCookie(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const item of cookieHeader.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0) continue;
    const name = item.slice(0, separator).trim();
    if (name !== WEB_REFRESH_COOKIE) continue;
    try {
      return decodeURIComponent(item.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export function webRefreshCookie(refreshToken: string): string {
  return `${WEB_REFRESH_COOKIE}=${encodeURIComponent(refreshToken)}; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearWebRefreshCookie(): string {
  return `${WEB_REFRESH_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

const WEB_SESSION_TTL_MS = COOKIE_MAX_AGE_SECONDS * 1000;
/**
 * A refresh token that was just rotated stays usable this long, so two tabs (or a quick
 * navigation) refreshing at the same moment never sign the viewer out.
 */
export const WEB_SESSION_ROTATION_GRACE_MS = 60_000;
/** Sliding expiry is re-saved at most once a day, which keeps Firestore writes low. */
const WEB_SESSION_EXTEND_EVERY_MS = 24 * 60 * 60 * 1000;

/** A rotated-away token inside its grace window (same account, still within 15 days). */
export function isWithinRotationGrace(
  session: Record<string, unknown> | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!session || session["revoked"] !== true) return false;
  // Signed out explicitly (or a legacy tombstone): never revive.
  if (typeof session["revokedAt"] === "string") return false;
  const rotatedAt =
    typeof session["rotatedAt"] === "string" ? Date.parse(session["rotatedAt"] as string) : NaN;
  if (!Number.isFinite(rotatedAt) || now - rotatedAt > WEB_SESSION_ROTATION_GRACE_MS) return false;
  return typeof session["expiresAt"] !== "number" || (session["expiresAt"] as number) > now;
}

async function refreshTokenPath(refreshToken: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(refreshToken));
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return "webRefreshSessions/" + hash;
}

export async function assertWebRefreshSessionActive(
  fs: Firestore,
  refreshToken: string,
): Promise<void> {
  const session = await fs.getDoc(await refreshTokenPath(refreshToken));
  // Missing records are accepted only to migrate cookies issued before this
  // server-side session registry was introduced.
  if (isWithinRotationGrace(session)) return;
  if (
    session &&
    (session["revoked"] === true ||
      typeof session["expiresAt"] !== "number" ||
      session["expiresAt"] <= Date.now())
  ) {
    throw new ApiError(
      401,
      "WEB_SESSION_REVOKED",
      "Your website session has expired. Sign in again.",
    );
  }
}

export async function rotateWebRefreshSession(
  fs: Firestore,
  previousRefreshToken: string,
  nextRefreshToken: string,
  uid: string,
): Promise<void> {
  const previousPath = await refreshTokenPath(previousRefreshToken);
  const nextPath = await refreshTokenPath(nextRefreshToken);
  const now = Date.now();
  if (previousPath === nextPath) {
    await fs.transact([previousPath], ([current]) => {
      if (
        current?.["revoked"] === true ||
        (current && (typeof current["expiresAt"] !== "number" || current["expiresAt"] <= now))
      ) {
        throw new ApiError(
          401,
          "WEB_SESSION_REVOKED",
          "Your website session has expired. Sign in again.",
        );
      }
      // Sliding 15-day window: only re-save when the stored expiry is more than a day old.
      if (
        current &&
        current["uid"] === uid &&
        typeof current["expiresAt"] === "number" &&
        current["expiresAt"] > now + WEB_SESSION_TTL_MS - WEB_SESSION_EXTEND_EVERY_MS
      ) {
        return { result: undefined, writes: [] };
      }
      return {
        result: undefined,
        writes: [
          {
            update: {
              name: fs.docName(previousPath),
              fields: encodeFields({
                uid,
                revoked: false,
                expiresAt: now + WEB_SESSION_TTL_MS,
              }),
            },
            updateMask: { fieldPaths: ["uid", "revoked", "expiresAt"] },
          },
        ],
      };
    });
    return;
  }
  await fs.transact([previousPath, nextPath], ([previous, next]) => {
    // Another tab already rotated this token a moment ago: accept it instead of signing out.
    const inGrace = isWithinRotationGrace(previous, now);
    if (
      (previous?.["revoked"] === true && !inGrace) ||
      (previous && (typeof previous["expiresAt"] !== "number" || previous["expiresAt"] <= now))
    ) {
      throw new ApiError(
        401,
        "WEB_SESSION_REVOKED",
        "Your website session has expired. Sign in again.",
      );
    }
    if (previous && previous["uid"] !== uid) {
      throw new ApiError(
        401,
        "WEB_SESSION_MISMATCH",
        "Your website session does not match this account.",
      );
    }
    if (next) {
      // A concurrent refresh already registered this exact next token for the same account.
      if (next["uid"] === uid && next["revoked"] !== true) {
        return { result: undefined, writes: [] };
      }
      throw new ApiError(
        409,
        "WEB_SESSION_ROTATION_CONFLICT",
        "The website session could not be rotated.",
      );
    }
    const writes: FirestoreWrite[] = [];
    if (previous && inGrace) {
      // Already rotated by another tab; keep its original rotation time (no grace extension).
    } else if (previous) {
      writes.push({
        update: {
          name: fs.docName(previousPath),
          fields: encodeFields({
            revoked: true,
            rotatedAt: new Date(now).toISOString(),
          }),
        },
        updateMask: { fieldPaths: ["revoked", "rotatedAt"] },
      });
    } else {
      // Tombstone legacy tokens on first use so they cannot be replayed after the new
      // cookie has been issued (after the same short grace as any other rotation).
      writes.push({
        update: {
          name: fs.docName(previousPath),
          fields: encodeFields({
            uid,
            revoked: true,
            createdAt: new Date(now).toISOString(),
            rotatedAt: new Date(now).toISOString(),
            expiresAt: now + WEB_SESSION_TTL_MS,
          }),
        },
        currentDocument: { exists: false },
      });
    }
    writes.push({
      update: {
        name: fs.docName(nextPath),
        fields: encodeFields({
          uid,
          revoked: false,
          createdAt: new Date(now).toISOString(),
          expiresAt: now + WEB_SESSION_TTL_MS,
        }),
      },
      currentDocument: { exists: false },
    });
    return { result: undefined, writes };
  });
}

export async function revokeWebRefreshSession(fs: Firestore, refreshToken: string): Promise<void> {
  const path = await refreshTokenPath(refreshToken);
  await fs.transact([path], ([current]) => {
    if (!current || current["revoked"] === true) return { result: undefined, writes: [] };
    return {
      result: undefined,
      writes: [
        {
          update: {
            name: fs.docName(path),
            fields: encodeFields({
              revoked: true,
              revokedAt: new Date().toISOString(),
            }),
          },
          updateMask: { fieldPaths: ["revoked", "revokedAt"] },
        },
      ],
    };
  });
}

export function requireSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const requestOrigin = new URL(request.url).origin;
  if (!origin || origin !== requestOrigin) {
    throw new ApiError(
      403,
      "CSRF_BLOCKED",
      "This session request must come from the BQ SQWAD TV website.",
    );
  }
}

export async function getWebSessionUser(
  request: Request,
): Promise<{ uid: string; email?: string } | null> {
  try {
    const authorization = request.headers.get("authorization");
    if (authorization?.startsWith("Bearer ")) {
      const token = authorization.slice("Bearer ".length);
      const user = await verifyFirebaseIdToken(token, getFirebaseProjectId());
      return { uid: user.uid, ...(user.email ? { email: user.email } : {}) };
    }
    const refreshToken = readWebRefreshCookie(request);
    if (refreshToken) {
      const refreshed = await refreshFirebaseWebSession(refreshToken);
      return { uid: refreshed.uid };
    }
    return null;
  } catch {
    return null;
  }
}
