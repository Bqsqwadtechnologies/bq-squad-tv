import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getUserProfile, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { viewerCountryFor } from "@/lib/server/residency";
import { isAdSuitableForViewer } from "@/lib/server/ads-policy";
import { canKidsProfileReceiveAds } from "@/lib/server/kids-mode";
import {
  AD_PLACEMENTS_DOC,
  PLACEMENT_SLOTS,
  readPlacementConfig,
  type PlacementSlot,
} from "@/lib/server/self-serve-ads";

/** Approved self-serve banners for one website placement, shuffled for rotation. */
export const Route = createFileRoute("/api/public/v1/ads/rotation")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const url = new URL(request.url);
          const slot = (url.searchParams.get("slot") ?? "").trim() as PlacementSlot;
          if (!PLACEMENT_SLOTS.includes(slot)) {
            throw new ApiError(400, "AD_SLOT_INVALID", "The ad placement is invalid.");
          }
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "ads-rotation:" + user.uid, { limit: 60, windowMs: 60_000 });
          const placements = readPlacementConfig(await fs.getDoc(AD_PLACEMENTS_DOC));
          const setting = placements[slot];
          if (!setting.enabled) return Response.json({ setting, ads: [] });

          const userDoc = await fs.getDoc("users/" + user.uid);
          const isKid =
            userDoc?.["childProfile"] === true ||
            userDoc?.["childMode"] === true ||
            userDoc?.["profileType"] === "child";
          if (!canKidsProfileReceiveAds(isKid)) return Response.json({ setting, ads: [] });
          const adSettings = await fs.getDoc("config/adSettings");
          if (adSettings?.["paidViewersAdFree"] === true) {
            const isPaid =
              userDoc?.["hasPaidSubscription"] === true ||
              userDoc?.["isPaidViewer"] === true ||
              (Array.isArray(userDoc?.["roleTags"]) && userDoc["roleTags"].includes("subscriber"));
            if (isPaid) return Response.json({ setting, ads: [] });
          }

          const profile = await getUserProfile(fs, user.uid);
          const country = await viewerCountryFor(fs, user.uid, request, userDoc);
          const rows = await fs.query("adCampaigns", {
            filters: [{ field: "status", op: "EQUAL", value: "ACTIVE" }],
            limit: 200,
          });
          const ads = rows
            .filter(
              (row) =>
                row["selfServe"] === true &&
                row["format"] !== "video" &&
                Array.isArray(row["platforms"]) &&
                row["platforms"].includes("web") &&
                Array.isArray(row["placements"]) &&
                row["placements"].includes(slot) &&
                typeof row["creativeUrl"] === "string" &&
                /^https:\/\//i.test(row["creativeUrl"]) &&
                isAdSuitableForViewer(row, profile.adultEligible, country),
            )
            .map((row) => ({
              id: row.__id,
              title: typeof row["title"] === "string" ? row["title"] : "Sponsored",
              advertiserName: typeof row["advertiserName"] === "string" ? row["advertiserName"] : "",
              creativeUrl: row["creativeUrl"] as string,
              clickUrl:
                typeof row["clickUrl"] === "string" && /^https:\/\//i.test(row["clickUrl"])
                  ? row["clickUrl"]
                  : null,
            }))
            .sort(() => Math.random() - 0.5)
            .slice(0, setting.maxAdsInRotation);
          return Response.json({ setting, ads, country: country || null });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
