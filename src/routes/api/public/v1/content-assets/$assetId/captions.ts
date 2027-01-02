import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getUserProfile, requireUser } from "@/lib/server/api";
import { optionalViewer } from "@/lib/server/catalog-cache";
import { isPlaybackChannel } from "@/lib/server/published-titles";
import { isReleased } from "@/lib/title-schedule";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { captionsFor } from "@/lib/server/caption-translation";
import { isCaptionLanguage } from "@/lib/caption-languages";

/**
 * A published title's captions as WebVTT: as uploaded (lang=original) or translated
 * automatically into the viewer's language. Served from our own domain so players load it
 * without cross-site restrictions.
 */
export const Route = createFileRoute("/api/public/v1/content-assets/$assetId/captions")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const assetId = params.assetId;
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId)) {
            throw new ApiError(400, "ASSET_ID_INVALID", "The content identifier is invalid.");
          }
          const lang = new URL(request.url).searchParams.get("lang") ?? "original";
          if (lang !== "original" && !isCaptionLanguage(lang)) {
            throw new ApiError(
              400,
              "LANGUAGE_UNSUPPORTED",
              "This caption language is not supported.",
            );
          }
          const user = await optionalViewer(request, requireUser);
          const fs = await Firestore.create();
          const asset = await fs.getDoc("contentAssets/" + assetId);
          const sourceUrl =
            typeof asset?.["subtitlesUrl"] === "string" ? asset["subtitlesUrl"] : "";
          const channelId = typeof asset?.["channelId"] === "string" ? asset["channelId"] : "";
          const channel = channelId ? await fs.getDoc("channels/" + channelId) : null;
          if (
            !asset ||
            !sourceUrl ||
            asset["status"] !== "ready" ||
            asset["contentStatus"] !== "published" ||
            !isReleased(asset) ||
            !channel ||
            !isPlaybackChannel(channel)
          ) {
            throw new ApiError(
              404,
              "CAPTIONS_UNAVAILABLE",
              "Captions are not available for this title.",
            );
          }
          if (channel["adultOnly"] === true || asset["adultOnly"] === true) {
            const profile = user ? await getUserProfile(fs, user.uid) : { adultEligible: false };
            if (!profile.adultEligible) {
              throw new ApiError(
                404,
                "CAPTIONS_UNAVAILABLE",
                "Captions are not available for this title.",
              );
            }
          }
          if (lang !== "original" && user) {
            await enforceRateLimit(fs, `caption-translate:${user.uid}`, {
              limit: 30,
              windowMs: 60 * 60 * 1000,
            });
          }
          const vtt = await captionsFor(fs, assetId, sourceUrl, lang, user !== null);
          return new Response(vtt, {
            headers: {
              "content-type": "text/vtt; charset=utf-8",
              "cache-control": "public, max-age=600",
            },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
