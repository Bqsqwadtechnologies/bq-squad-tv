import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { requireAppCheck } from "@/lib/server/firebase-app-check";
import { errorBody } from "@/lib/server/api";
import {
  assertWebRefreshSessionActive,
  readWebRefreshCookie,
  refreshFirebaseWebSession,
  rotateWebRefreshSession,
  requireSameOrigin,
  webRefreshCookie,
} from "@/lib/server/web-session";

/** Sign-out and expiry decisions still apply; only Firestore outages are ignored. */
async function keepSignedInIfFirestoreDown(task: () => Promise<void>): Promise<void> {
  try {
    await task();
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) throw error;
    console.warn("Web session registry unavailable; keeping the viewer signed in.", error);
  }
}

export const Route = createFileRoute("/api/public/v1/auth/web/session/refresh")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          requireSameOrigin(request);
          await requireAppCheck(request);
          const refreshToken = readWebRefreshCookie(request);
          if (!refreshToken) {
            throw new ApiError(401, "WEB_SESSION_MISSING", "Sign in to continue.");
          }
          // The session list lives in Firestore. If Firestore is unavailable (for example the
          // daily quota ran out), keep the viewer signed in: Firebase still checks the refresh
          // token itself, so a signed-out or disabled account cannot get a new sign-in token.
          const fs = await Firestore.create().catch(() => null);
          if (fs)
            await keepSignedInIfFirestoreDown(() =>
              assertWebRefreshSessionActive(fs, refreshToken),
            );
          const session = await refreshFirebaseWebSession(refreshToken);
          if (fs) {
            await keepSignedInIfFirestoreDown(() =>
              rotateWebRefreshSession(fs, refreshToken, session.refreshToken, session.uid),
            );
          }
          return Response.json(
            { idToken: session.idToken, expiresInSeconds: session.expiresInSeconds },
            {
              headers: {
                "set-cookie": webRefreshCookie(session.refreshToken),
                "cache-control": "no-store",
                pragma: "no-cache",
              },
            },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
