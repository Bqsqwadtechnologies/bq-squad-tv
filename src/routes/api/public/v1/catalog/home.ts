import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getUserProfile, requireUser } from "@/lib/server/api";
import { toChannelSummary, visibleChannels } from "./-shared";
import { isAvailableInRegion } from "@/lib/server/region-availability";
import { refreshCloudflareLiveStatus } from "@/lib/server/cloudflare-stream";
import {
  isPlaybackChannel,
  isTitleLive,
  rescueApprovedTitles,
  TITLE_CATEGORIES,
} from "@/lib/server/published-titles";
import { accountCountryFromProfile } from "@/lib/server/residency";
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
          const [profile, rawProfile] = await Promise.all([
            getUserProfile(fs, user.uid),
            fs.getDoc("users/" + user.uid).catch(() => null),
          ]);
          // Account country: owner-assigned test country, else the confirmed 10-day IP country.
          const viewerCountry = accountCountryFromProfile(rawProfile, request) ?? "";
          // Approved titles that are not live yet get published or queued (throttled to 1/min).
          await rescueApprovedTitles(fs).catch((error) =>
            console.warn("[catalog-home] title rescue failed", String(error).slice(0, 120)),
          );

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
          // The Zillionaire curation rule wins over the rule saved at upload time.
          const regionRuleFor = (asset: Record<string, unknown>) => {
            const override = overrideByAsset.get(String(asset["__id"] ?? ""));
            return override?.["regionAvailability"] ?? asset["regionAvailability"];
          };
          const regionAllowedAssets = featuredAssets.filter((asset) => {
            if (!isTitleLive(asset)) return false;
            if (asset["adultOnly"] === true && !profile.adultEligible) return false;
            return isAvailableInRegion(regionRuleFor(asset), viewerCountry);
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

          const playableAssets = regionAllowedAssets.filter(
            (asset) =>
              typeof asset["channelId"] === "string" &&
              titleChannelTitle(asset["channelId"] as string) !== null,
          );
          const toHomeItem = (asset: Record<string, unknown> & { __id: string }) => {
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
              posterUrl:
                typeof asset["posterUrl"] === "string"
                  ? asset["posterUrl"]
                  : typeof asset["thumbnailUrl"] === "string"
                    ? asset["thumbnailUrl"]
                    : null,
              averageStars: typeof asset["averageStars"] === "number" ? asset["averageStars"] : 0,
              ratingCount: typeof asset["ratingCount"] === "number" ? asset["ratingCount"] : 0,
              featureRank: typeof asset["featureRank"] === "number" ? asset["featureRank"] : 10_000,
              publishedAt: typeof asset["publishedAt"] === "string" ? asset["publishedAt"] : null,
              pricingMode: asset["pricingMode"] === "per_minute" ? "per_minute" : "free",
              durationSeconds: Number(asset["durationSeconds"] || 0),
              href: "/content/" + asset.__id,
            };
          };

          // Every live title, featured ones first (by rank), then the newest.
          const featuredContent = playableAssets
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
            .map(toHomeItem);

          // New on BQ SQWAD TV: newest live titles first, regardless of feature rank.
          const newArrivals = [...playableAssets]
            .sort((left, right) =>
              String(right["publishedAt"] ?? right["liveAt"] ?? "").localeCompare(
                String(left["publishedAt"] ?? left["liveAt"] ?? ""),
              ),
            )
            .slice(0, 30)
            .map(toHomeItem);

          // One rail per category that has at least one live title.
          const categoriesOf = (asset: Record<string, unknown>): string[] => {
            const override = overrideByAsset.get(String(asset["__id"] ?? ""));
            const values = [
              asset["category"],
              ...(Array.isArray(asset["categories"]) ? asset["categories"] : []),
              ...(Array.isArray(override?.["categories"])
                ? (override["categories"] as unknown[])
                : []),
            ]
              .filter((value): value is string => typeof value === "string" && value.length > 0)
              .map((value) => value.trim().toLowerCase());
            return [...new Set(values)];
          };
          const knownCategories = TITLE_CATEGORIES as readonly string[];
          const categoryRails = knownCategories
            .map((category) => ({
              category,
              items: playableAssets
                .filter((asset) => categoriesOf(asset).includes(category.toLowerCase()))
                .sort((left, right) =>
                  String(right["publishedAt"] ?? "").localeCompare(
                    String(left["publishedAt"] ?? ""),
                  ),
                )
                .slice(0, 30)
                .map(toHomeItem),
            }))
            .filter((rail) => rail.items.length > 0);

          // Approved titles still being prepared, with their live progress, so new uploads are
          // visible straight away instead of silently missing.
          const preparing = (
            (await fs
              .query("contentAssets", {
                filters: [{ field: "approvalStatus", op: "EQUAL", value: "approved" }],
                limit: 100,
              })
              .catch(() => [])) as Array<Record<string, unknown> & { __id: string }>
          )
            .filter(
              (asset) =>
                !isTitleLive(asset) &&
                asset["status"] !== "deleted" &&
                asset["testOnly"] !== true &&
                !(asset["adultOnly"] === true && !profile.adultEligible) &&
                isAvailableInRegion(regionRuleFor(asset), viewerCountry),
            )
            .sort((left, right) =>
              String(right["approvedAt"] ?? right["updatedAt"] ?? "").localeCompare(
                String(left["approvedAt"] ?? left["updatedAt"] ?? ""),
              ),
            )
            .slice(0, 20)
            .map((asset) => ({
              id: asset.__id,
              title: typeof asset["title"] === "string" ? asset["title"] : "Untitled",
              category: typeof asset["category"] === "string" ? asset["category"] : "Movies",
              posterUrl: typeof asset["posterUrl"] === "string" ? asset["posterUrl"] : null,
              status: asset["status"] === "transcode_failed" ? "failed" : "preparing",
              progressPercent:
                typeof asset["processingProgress"] === "number"
                  ? Math.max(0, Math.min(99, Math.round(asset["processingProgress"] as number)))
                  : 0,
              stage:
                typeof asset["processingStage"] === "string" ? asset["processingStage"] : "queued",
            }));

          const now = Date.now();
          const inTwoHours = now + 2 * 60 * 60 * 1000;

          return Response.json(
            {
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
              newArrivals,
              categoryRails,
              preparing,
              viewerCountry: viewerCountry || null,
            },
            { headers: { "cache-control": "private, no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
