import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { viewerKeyFor } from "@/lib/server/ads-account";
import { serveAds } from "@/lib/server/ads-serving";
import { PLACEMENT_SLOTS, type PlacementSlot } from "@/lib/server/self-serve-ads";

/** Public: website ad rotation (same as /ads/serve with platform=web). */
export const Route = createFileRoute("/api/public/v1/ads/rotation")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const slot = (
            new URL(request.url).searchParams.get("slot") ?? ""
          ).trim() as PlacementSlot;
          if (!PLACEMENT_SLOTS.includes(slot)) {
            throw new ApiError(400, "AD_SLOT_INVALID", "The ad placement is invalid.");
          }
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "ads-serve:" + (await viewerKeyFor(request, null)), {
            limit: 120,
            windowMs: 60_000,
          });
          return Response.json(await serveAds(fs, request, slot, "web"), {
            headers: { "cache-control": "no-store" },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
