import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { viewerKeyFor } from "@/lib/server/ads-account";
import { serveAds } from "@/lib/server/ads-serving";
import { PLACEMENT_SLOTS, type PlacementSlot } from "@/lib/server/self-serve-ads";

/**
 * Public: approved ads for one placement, for signed-in and signed-out viewers alike.
 * Each ad carries a short-lived signed token used to count its view.
 */
export const Route = createFileRoute("/api/public/v1/ads/serve")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const slot = (url.searchParams.get("slot") ?? "").trim() as PlacementSlot;
          const platform = url.searchParams.get("platform") === "android" ? "android" : "web";
          if (!PLACEMENT_SLOTS.includes(slot)) {
            throw new ApiError(400, "AD_SLOT_INVALID", "The ad placement is invalid.");
          }
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "ads-serve:" + (await viewerKeyFor(request, null)), {
            limit: 120,
            windowMs: 60_000,
          });
          const result = await serveAds(fs, request, slot, platform);
          return Response.json(result, { headers: { "cache-control": "no-store" } });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
