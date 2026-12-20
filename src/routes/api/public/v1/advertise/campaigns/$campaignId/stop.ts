import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { closeCampaignWithRefund } from "@/lib/server/self-serve-ads";

export const Route = createFileRoute("/api/public/v1/advertise/campaigns/$campaignId/stop")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          if (!/^ss_[A-Za-z0-9]{1,40}$/.test(params.campaignId)) {
            throw new ApiError(400, "AD_ID_INVALID", "The campaign identifier is invalid.");
          }
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "advertise-stop:" + user.uid, { limit: 30, windowMs: 60_000 });
          const campaign = await fs.getDoc(`adCampaigns/${params.campaignId}`);
          if (!campaign || campaign["advertiserUid"] !== user.uid) {
            throw new ApiError(404, "AD_NOT_FOUND", "This campaign was not found.");
          }
          const result = await closeCampaignWithRefund(
            fs,
            params.campaignId,
            "STOPPED",
            { uid: user.uid },
            ["AWAITING_FUNDS", "PENDING_REVIEW", "ACTIVE", "PAUSED"],
          );
          return Response.json(result);
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
