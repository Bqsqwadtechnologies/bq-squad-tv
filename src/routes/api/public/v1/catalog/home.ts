import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getUserProfile, requireUser } from "@/lib/server/api";
import { toChannelSummary, visibleChannels } from "./-shared";
import { isAvailableInRegion } from "@/lib/server/region-availability";
import { refreshCloudflareLiveStatus } from "@/lib/server/cloudflare-stream";
import { isPlaybackChannel, isTitleLive } from "@/lib/server/published-titles";
import {
  calculateLiveTrendingScore,
  calculateVodTrendingScore,
  getHeroBannerSlots,
  getHomeRailsConfig,
  getTrendingConfig,
  mergeTrendingWithPromotions,
  type PromotionRecord,
  type TrendingItem,
} from "@/lib/server/trending";

export const Route = createFileRoute("/api/public/v1/catalog/home")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const profile = await getUserProfile(fs, user.uid);
          const viewerCountry = request.headers.get("cf-ipcountry")?.trim().toUpperCase() ?? "";

          const [
            rawChannels,
            featuredAssets,
            promotions,
            trendingConfig,
            homeRails,
            heroSlots,
            movieOverrides,
          ] = await Promise.all([
            fs
              .query("channels", {
                filters: [{ field: "published", op: "EQUAL", value: true }],
                limit: 200,
              })
              .catch(() => []),
            // One equality filter needs no composite index; liveness is checked below.
            fs
              .query("contentAssets", {
                filters: [{ field: "contentStatus", op: "EQUAL", value: "published" }],
                limit: 500,
              })
              .catch(() => []),
            fs
              .query("trendingPromotions", {
                filters: [{ field: "status", op: "EQUAL", value: "ACTIVE" }],
                limit: 50,
              })
              .catch(() => []),
            getTrendingConfig(fs),
            getHomeRailsConfig(fs),
            getHeroBannerSlots(fs, {
              country: viewerCountry,
              audience: profile.adultEligible ? "all" : "kids",
            }),
            fs.query("movie_curation_overrides", { limit: 500 }).catch(() => []),
          ]);

          const channels = visibleChannels(rawChannels, profile.adultEligible).filter((channel) =>
            isAvailableInRegion(channel["regionAvailability"], viewerCountry),
          );
          // Cloudflare-backed live channels go live on their own when the encoder connects.
          await refreshCloudflareLiveStatus(fs, channels);
          const overrideByAsset = new Map<string, Record<string, unknown>>();
          for (const override of movieOverrides) {
            const assetId = String(override["assetId"] || override["__id"] || "");
            if (assetId) overrideByAsset.set(assetId, override);
          }
          // Titles ride on carrier channels (a producer's title channel or the platform library)
          // that never appear in channel lists, so resolve those separately.
          const carrierIds = [
            ...new Set(
              featuredAssets
                .map((asset) => (typeof asset["channelId"] === "string" ? asset["channelId"] : ""))
                .filter((id) => id && !channels.some((channel) => channel.__id === id)),
            ),
          ];
          const carriers = new Map<string, Record<string, unknown> | null>();
          await Promise.all(
            carrierIds.map(async (id) => {
              carriers.set(id, await fs.getDoc("channels/" + id).catch(() => null));
            }),
          );
          const titleChannelTitle = (channelId: string): string | null => {
            const listed = channels.find((channel) => channel.__id === channelId);
            if (listed) return typeof listed["title"] === "string" ? listed["title"] : "Channel";
            const carrier = carriers.get(channelId);
            if (!carrier || !isPlaybackChannel(carrier)) return null;
            if (carrier["adultOnly"] === true && !profile.adultEligible) return null;
            return carrier["isSystemLibrary"] === true
              ? "BQ SQWAD TV"
              : String(carrier["title"] ?? carrier["name"] ?? "BQ SQWAD TV");
          };
          const regionAllowedAssets = featuredAssets.filter((asset) => {
            if (!isTitleLive(asset)) return false;
            if (asset["adultOnly"] === true && !profile.adultEligible) return false;
            const override = overrideByAsset.get(asset.__id);
            return isAvailableInRegion(
              asset["regionAvailability"] ?? override?.["regionAvailability"],
              viewerCountry,
            );
          });
          const summaries = channels.map(toChannelSummary);

          // 1. Organic scored trending calculation
          const organicItems: TrendingItem[] = [];
          for (const ch of channels) {
            const currentViewers = Number(ch["currentViewers"] || 0);
            const totalWatchMinutes = Number(ch["totalWatchMinutes"] || 0);
            const score = calculateLiveTrendingScore(
              {
                currentViewers,
                watchMinutesPastHour: Math.round(totalWatchMinutes * 0.2),
              },
              trendingConfig,
            );
            organicItems.push({
              id: ch.__id,
              targetType: "channel",
              title: typeof ch["title"] === "string" ? ch["title"] : "Channel",
              category: typeof ch["category"] === "string" ? ch["category"] : "Live TV",
              posterUrl: typeof ch["logoUrl"] === "string" ? ch["logoUrl"] : null,
              channelId: ch.__id,
              score,
              rank: 0,
              viewerCount: currentViewers,
              isLive: ch["isLive"] === true,
              ...(ch["ratePerMinuteMinor"]
                ? { pricePerMinute: (Number(ch["ratePerMinuteMinor"]) / 100).toFixed(2) }
                : {}),
            });
          }

          for (const asset of regionAllowedAssets) {
            if (
              typeof asset["channelId"] === "string" &&
              titleChannelTitle(asset["channelId"] as string) !== null
            ) {
              const watchMinutes = Number(asset["watchMinutes"] || 0);
              const uniqueViewers = Number(asset["uniqueViewers"] || 0);
              const score = calculateVodTrendingScore(
                {
                  watchMinutesPast24h: watchMinutes,
                  uniqueViewersPast24h: uniqueViewers,
                  completionRate: Number(asset["completionRate"] || 0.6),
                },
                trendingConfig,
              );
              organicItems.push({
                id: asset.__id,
                targetType: "movie",
                title: typeof asset["title"] === "string" ? asset["title"] : "Untitled",
                category: typeof asset["category"] === "string" ? asset["category"] : "Movie",
                posterUrl: typeof asset["posterUrl"] === "string" ? asset["posterUrl"] : null,
                channelId: asset["channelId"] as string,
                score,
                rank: 0,
                viewerCount: uniqueViewers,
                isLive: false,
              });
            }
          }

          const typedPromotions = promotions as unknown as PromotionRecord[];
          const computedTrending = mergeTrendingWithPromotions(
            organicItems,
            typedPromotions,
            trendingConfig,
          );

          // Every live title, featured ones first (by rank), then the newest.
          const featuredContent = regionAllowedAssets
            .filter(
              (asset) =>
                typeof asset["channelId"] === "string" &&
                titleChannelTitle(asset["channelId"] as string) !== null,
            )
            .sort((left, right) => {
              const lf = left["featured"] === true ? 0 : 1;
              const rf = right["featured"] === true ? 0 : 1;
              if (lf !== rf) return lf - rf;
              const leftRank =
                typeof left["featureRank"] === "number" ? (left["featureRank"] as number) : 10_000;
              const rightRank =
                typeof right["featureRank"] === "number"
                  ? (right["featureRank"] as number)
                  : 10_000;
              if (leftRank !== rightRank) return leftRank - rightRank;
              return String(right["publishedAt"] ?? "").localeCompare(
                String(left["publishedAt"] ?? ""),
              );
            })
            .map((asset) => {
              const channelId = asset["channelId"] as string;
              return {
                id: asset.__id,
                channelId,
                channelTitle: titleChannelTitle(channelId) ?? "BQ SQWAD TV",
                title: typeof asset["title"] === "string" ? asset["title"] : "Untitled",
                category: typeof asset["category"] === "string" ? asset["category"] : "Movie",
                genre:
                  typeof asset["genre"] === "string"
                    ? asset["genre"]
                    : Array.isArray(asset["genres"])
                      ? asset["genres"]
                          .filter((value): value is string => typeof value === "string")
                          .join(", ")
                      : "",
                posterUrl: typeof asset["posterUrl"] === "string" ? asset["posterUrl"] : null,
                averageStars: typeof asset["averageStars"] === "number" ? asset["averageStars"] : 0,
                ratingCount: typeof asset["ratingCount"] === "number" ? asset["ratingCount"] : 0,
                featureRank:
                  typeof asset["featureRank"] === "number" ? asset["featureRank"] : 10_000,
              };
            });

          const now = Date.now();
          const inTwoHours = now + 2 * 60 * 60 * 1000;

          return Response.json({
            heroSlots,
            rails: homeRails.filter((r) => r.enabled),
            liveNow: summaries.filter((channel) => channel.isLive),
            startingSoon: channels
              .filter((channel) => {
                const startsAt =
                  typeof channel["nextProgrammeStartsAt"] === "string"
                    ? Date.parse(channel["nextProgrammeStartsAt"] as string)
                    : null;
                return startsAt !== null && startsAt > now && startsAt <= inTwoHours;
              })
              .map(toChannelSummary),
            channels: summaries,
            replays: channels
              .filter((channel) => channel["hasReplays"] === true)
              .map(toChannelSummary),
            continueWatching: [],
            trending: computedTrending,
            featuredContent,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
