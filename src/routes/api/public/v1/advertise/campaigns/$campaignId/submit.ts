import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { reserveCampaignBudget } from "@/lib/server/self-serve-ads";

/** Reserves the ad's budget from the ads account (after a deposit) and sends it for approval. */
export const Route = createFileRoute("/api/public/v1/advertise/campaigns/$campaignId/submit")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          if (!/^ss_[A-Za-z0-9]{1,40}$/.test(params.campaignId)) {
            throw new ApiError(400, "AD_ID_INVALID", "The ad identifier is invalid.");
          }
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "advertise-submit:" + user.uid, {
            limit: 30,
            windowMs: 60_000,
          });
          const result = await reserveCampaignBudget(fs, params.campaignId, user.uid);
          return Response.json(result);
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
