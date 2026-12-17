import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore, createFirebaseCustomToken } from "@/lib/server/firebase-admin";
import { errorBody, parseBody } from "@/lib/server/api";
import { requireSameOrigin } from "@/lib/server/web-session";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { redeemHandoff } from "@/lib/server/web-handoff";

const schema = z.object({ code: z.string().min(1).max(128) });

/** Website side of the app hand-off: swaps a one-time code for a short-lived sign-in token. */
export const Route = createFileRoute("/api/public/v1/auth/web/handoff/redeem")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          requireSameOrigin(request);
          const body = await parseBody(request, schema);
          const fs = await Firestore.create();
          const ip =
            request.headers.get("cf-connecting-ip") ||
            request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
            "unknown";
          await enforceRateLimit(fs, `web-handoff-redeem:${ip}`, { limit: 30, windowMs: 600_000 });
          const { uid, next } = await redeemHandoff(fs, body.code);
          const customToken = await createFirebaseCustomToken(uid);
          return Response.json({ customToken, next }, { headers: { "cache-control": "no-store" } });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
