import { createFileRoute } from "@tanstack/react-router";
import { viewerCountryFor } from "@/lib/server/residency";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { adultForAds, errorBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  isAdPlacementAllowed,
  isOverlayBlockingPicture,
  normalizePlacement,
  PLACEMENT_GEOMETRIES,
} from "@/lib/server/ads-policy";

const validSlots = new Set([
  "pre_roll",
  "mid_roll",
  "half_time",
  "between_segments",
  "home_banner",
  "web_banner",
  "top",
  "bottom",
  "left",
  "right",
  "companion",
]);

export const Route = createFileRoute("/api/public/v1/ads/next")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const url = new URL(request.url);
          const rawPlatform = url.searchParams.get("platform") ?? "android";
          const rawSlot = url.searchParams.get("slot") ?? "";
          const channelId = url.searchParams.get("channelId") ?? "";
          const device =
            url.searchParams.get("device") ?? (rawPlatform === "android" ? "phone" : "desktop");

          if (rawPlatform !== "android" && rawPlatform !== "web") {
            throw new ApiError(400, "AD_PLATFORM_INVALID", "The ad platform is invalid.");
          }

          const slot = rawSlot.trim().toLowerCase().replace(/-/g, "_");

          if (isOverlayBlockingPicture(slot)) {
            throw new ApiError(
              400,
              "AD_SLOT_INVALID",
              "Pop-ups and overlays blocking the video picture are not permitted.",
            );
          }

          if (!validSlots.has(slot)) {
            throw new ApiError(400, "AD_SLOT_INVALID", "The ad placement is invalid.");
          }

          const fs = await Firestore.create();
          await enforceRateLimit(fs, "ads-next:" + rawPlatform + ":" + user.uid, {
            limit: 60,
            windowMs: 60_000,
          });

          const userDoc = await fs.getDoc("users/" + user.uid);
          const isKid =
            userDoc?.["childProfile"] === true ||
            userDoc?.["childMode"] === true ||
            userDoc?.["profileType"] === "child";

          let isAdultChannel = false;
          if (channelId) {
            const channel = await fs.getDoc("channels/" + channelId);
            isAdultChannel =
              channel?.["adultOnly"] === true ||
              channel?.["ageRating"] === "18+" ||
              channel?.["ageRestricted"] === true;
          }

          // Non-interruptive placement & kids / adult checks
          const placementCheck = isAdPlacementAllowed({
            slot,
            isKidsMode: isKid,
            channelAdultOnly: isAdultChannel,
            device,
          });

          if (!placementCheck.allowed) {
            return Response.json(null);
          }

          const adSettings = await fs.getDoc("config/adSettings");
          if (adSettings?.["paidViewersAdFree"] === true) {
            const isPaid =
              userDoc?.["hasPaidSubscription"] === true ||
              userDoc?.["isPaidViewer"] === true ||
              (Array.isArray(userDoc?.["roleTags"]) && userDoc["roleTags"].includes("subscriber"));
            if (isPaid) return Response.json(null);
          }

          // Ads rated 18 reach viewers who are 18+ by the date of birth given at registration.
          const adultViewer = adultForAds(userDoc);
          const viewerCountry = await viewerCountryFor(fs, user.uid, request, userDoc);
          const provider = await fs.getDoc("adProviders/" + rawPlatform);
          // Self-serve (BQ SQWAD Ads) campaigns are approved by an admin and paid from the
          // advertiser's wallet, so they serve even when the network provider is switched off.
          const providerEnabled = !!provider && provider["enabled"] === true;

          const campaigns = await fs.query("adCampaigns", {
            filters: [{ field: "status", op: "EQUAL", value: "ACTIVE" }],
            limit: 100,
          });

          const now = Date.now();
          const eligible = campaigns.filter((campaign) => {
            if (!providerEnabled && campaign["selfServe"] !== true) return false;
            // Only ads with a usable picture can be shown; skip the rest instead of showing nothing.
            const picture = campaign["creativeUrl"];
            if (typeof picture !== "string" || !/^https:\/\//i.test(picture)) return false;
            const paused = Array.isArray(campaign["pausedCountries"])
              ? (campaign["pausedCountries"] as string[])
              : [];
            if (viewerCountry && paused.includes(viewerCountry)) return false;
            // Producer promotions are not normal ads: no ARCON needed, so Nigeria sees them too.
            const rules =
              campaign["format"] === "promo"
                ? { ...campaign, excludedTerritoryCodes: [] }
                : campaign;
            const suitability = isAdPlacementAllowed({
              slot,
              isKidsMode: isKid,
              channelAdultOnly: isAdultChannel,
              device,
              campaign: rules,
              adultEligible: adultViewer,
              viewerCountry,
            });
            if (!suitability.allowed) return false;

            const campaignPlatforms = Array.isArray(campaign["platforms"])
              ? campaign["platforms"]
              : [];
            const campaignPlacements = Array.isArray(campaign["placements"])
              ? campaign["placements"].map((p: string) => p.replace(/-/g, "_"))
              : [];

            return (
              campaignPlatforms.includes(rawPlatform) &&
              campaignPlacements.includes(slot) &&
              (!campaign["startsAt"] ||
                (typeof campaign["startsAt"] === "string" &&
                  Date.parse(campaign["startsAt"]) <= now)) &&
              (!campaign["endsAt"] ||
                (typeof campaign["endsAt"] === "string" && Date.parse(campaign["endsAt"]) > now)) &&
              (campaign["channelIds"] === undefined ||
                (Array.isArray(campaign["channelIds"]) &&
                  campaign["channelIds"].includes(channelId)))
            );
          });

          // Rotate between eligible campaigns so every approved advertiser gets views.
          const ad = eligible[Math.floor(Math.random() * eligible.length)];
          if (!ad) return Response.json(null);

          const creativeUrl = typeof ad["creativeUrl"] === "string" ? ad["creativeUrl"] : "";
          if (!creativeUrl || !/^https:\/\//i.test(creativeUrl)) return Response.json(null);

          const normPlacement = normalizePlacement(slot);
          const geometry = normPlacement ? PLACEMENT_GEOMETRIES[normPlacement] : null;

          return Response.json({
            id: ad.__id,
            campaignId: typeof ad["campaignId"] === "string" ? ad["campaignId"] : ad.__id,
            title: typeof ad["title"] === "string" ? ad["title"] : "Sponsored",
            creativeUrl,
            videoUrl: typeof ad["videoUrl"] === "string" ? ad["videoUrl"] : null,
            skipAfterSeconds:
              typeof ad["skipAfterSeconds"] === "number" ? ad["skipAfterSeconds"] : null,
            durationSeconds: typeof ad["durationSeconds"] === "number" ? ad["durationSeconds"] : 15,
            clickUrl:
              typeof ad["clickUrl"] === "string" && /^https:\/\//i.test(ad["clickUrl"])
                ? ad["clickUrl"]
                : null,
            rewardEnabled: false,
            providerId:
              typeof provider?.["providerId"] === "string" ? provider["providerId"] : null,
            geometry: geometry
              ? {
                  placement: geometry.placement,
                  isNonInterruptive: geometry.isNonInterruptive,
                  safeMarginPx: geometry.safeMarginPx,
                }
              : null,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
