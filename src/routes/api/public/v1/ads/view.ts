import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { verifyViewToken } from "@/lib/server/ads-account";
import { resolveViewer } from "@/lib/server/ads-serving";
import {
  AD_PRICES_DOC,
  readPriceConfig,
  recordSelfServeClick,
  recordSelfServeView,
} from "@/lib/server/self-serve-ads";

const schema = z.object({
  token: z.string().min(20).max(1200),
  event: z.enum(["impression", "click", "complete", "skip"]),
});

/**
 * Public: counts a view (and charges the advertiser) or a tap, for an ad the server
 * really served to this same viewer. The token pins the ad, viewer, country and slot.
 */
export const Route = createFileRoute("/api/public/v1/ads/view")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const body = await parseBody(request, schema);
          const fs = await Firestore.create();
          const viewer = await resolveViewer(fs, request);
          // Signed-out visitors that did not pass App Check see ads but are never counted.
          if (!viewer.countable) {
            throw new ApiError(
              401,
              "APP_CHECK_REQUIRED",
              "This request requires Firebase App Check attestation.",
            );
          }
          await enforceRateLimit(fs, "ads-view:" + viewer.key, { limit: 60, windowMs: 60_000 });
          const claims = await verifyViewToken(body.token);
          if (claims.v !== viewer.key) {
            throw new ApiError(
              403,
              "AD_VIEW_TOKEN_MISMATCH",
              "This ad view belongs to another viewer.",
            );
          }
          let charged = false;
          let completed = false;
          if (body.event === "impression") {
            const prices = readPriceConfig(await fs.getDoc(AD_PRICES_DOC));
            const outcome = await recordSelfServeView(fs, {
              campaignId: claims.c,
              viewerKey: claims.v,
              country: claims.k,
              prices,
            });
            charged = outcome.charged;
            completed = outcome.charged && outcome.completed;
          } else if (body.event === "click") {
            await recordSelfServeClick(fs, claims.c, claims.k);
          }
          return Response.json({ recorded: true, charged, completed });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
