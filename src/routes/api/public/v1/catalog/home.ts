import { createFileRoute } from "@tanstack/react-router";
import { channelPriceLabel, viewerPriceContext } from "@/lib/server/viewer-display-price";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, userProfileFromDoc, requireUser } from "@/lib/server/api";
import { toChannelSummary, visibleChannels } from "./-shared";
import { isAvailableInRegion } from "@/lib/server/region-availability";
import { refreshCloudflareLiveStatus } from "@/lib/server/cloudflare-stream";
import {
  isPlaybackChannel,
  isTitleVisibleToViewers,
  rescueApprovedTitles,
  TITLE_CATEGORIES,
} from "@/lib/server/published-titles";
import { accountCountryFromProfile } from "@/lib/server/residency";
import { ensureLikeCounts, titleStatsFromAsset } from "@/lib/server/title-stats";
import { cachedValue, cachingFirestore, optionalViewer } from "@/lib/server/catalog-cache";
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
import { hasTrailer, trailerPath } from "@/lib/server/trailers";
import { isCampaignLive } from "@/lib/server/self-serve-ads";
import { isProducerPromotion } from "@/lib/server/ads-serving";
import { getDiscoverySettings } from "@/lib/server/discovery";
import { rankTopRated } from "@/lib/discovery/ranking";
import { timedHandler } from "@/lib/server/api-timing";

export const Route = createFileRoute("/api/public/v1/catalog/home")({
  server: {
    handlers: {
      GET: timedHandler("catalog.home", async ({ request }: { request: Request }) => {
        try {
          // Signed-out visitors can browse too: they get the general (non-adult) catalog.
          const user = await optionalViewer(request, requireUser);
          const fs = await Firestore.create();
          // One profile read serves both the age check and the account country.
          const rawProfile = user ? await fs.getDoc("users/" + user.uid).catch(() => null) : null;
          const profile = user ? userProfileFromDoc(rawProfile) : { adultEligible: false };
          // Account country: owner-assigned test country, else the confirmed 3-day IP country.
          const viewerCountry = accountCountryFromProfile(rawProfile, request) ?? "";
          // Prices are shown in the viewer's own currency, exactly as they will be charged.
          const priceCtx = await viewerPriceContext(fs, user?.uid ?? null, viewerCountry);
          // Approved titles that are not live yet get published or queued. Runs at most every
          // 15 minutes, not once per visitor.
          await cachedValue(
            "catalog-home:rescue",
            async () => {
              await rescueApprovedTitles(fs).catch((error) =>
                console.warn("[catalog-home] title rescue failed", String(error).slice(0, 120)),
              );
              return true;
            },
            15 * 60_000,
          );
          // Shared catalog documents are read once a minute and reused for every visitor.
          const catalogFs = cachingFirestore(fs);

          const [
            rawChannels,
            featuredAssets,
            promotions,
            trendingConfig,
            homeRails,
            heroSlots,
            movieOverrides,
            promoCampaigns,
            discovery,
          ] = await Promise.all([
            catalogFs
              .query("channels", {
                filters: [{ field: "published", op: "EQUAL", value: true }],
                limit: 200,
              })
              .catch(() => []),
            // One equality filter needs no composite index; liveness is checked below.
            catalogFs
              .query("contentAssets", {
                filters: [{ field: "contentStatus", op: "EQUAL", value: "published" }],
                limit: 500,
              })
              .catch(() => []),
            catalogFs
              .query("trendingPromotions", {
                filters: [{ field: "status", op: "EQUAL", value: "ACTIVE" }],
                limit: 50,
              })
              .catch(() => []),
            getTrendingConfig(catalogFs),
            getHomeRailsConfig(catalogFs),
            getHeroBannerSlots(catalogFs, {
              country: viewerCountry,
              audience: profile.adultEligible ? "all" : "kids",
            }),
            catalogFs.query("movie_curation_overrides", { limit: 500 }).catch(() => []),
            // Producers' paid title promotions (Producer → Promote) put a title in the spotlight.
            catalogFs
              .query("adCampaigns", {
                filters: [{ field: "status", op: "EQUAL", value: "ACTIVE" }],
                limit: 300,
              })
              .catch(() => []),
            getDiscoverySettings(catalogFs),
          ]);

          const channels = visibleChannels(rawChannels, profile.adultEligible).filter((channel) =>
            isAvailableInRegion(channel["regionAvailability"], viewerCountry),
          );
          // Cloudflare-backed live channels go live on their own when the encoder connects.
          // The encoder check runs at most every 30 seconds per server and is shared.
          const liveState = await cachedValue(
            "catalog-home:live-status",
            async () => {
              const all = visibleChannels(rawChannels, true).map((channel) => ({ ...channel }));
              await refreshCloudflareLiveStatus(fs, all);
              return new Map(
                all.map((channel) => [
                  String(channel.__id),
                  {
                    isLive: channel["isLive"],
                    streamStatus: channel["streamStatus"],
                    liveCheckedAt: channel["liveCheckedAt"],
                  },
                ]),
              );
            },
            30_000,
          ).catch(() => new Map<string, Record<string, unknown>>());
          for (const channel of channels) {
            const state = liveState.get(String(channel.__id));
            if (state) Object.assign(channel, state);
          }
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
              carriers.set(id, await catalogFs.getDoc("channels/" + id).catch(() => null));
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
            if (!isTitleVisibleToViewers(asset)) return false;
            if (asset["adultOnly"] === true && !profile.adultEligible) return false;
            return isAvailableInRegion(regionRuleFor(asset), viewerCountry);
          });
          const summaries = channels.map(toChannelSummary);

          // Likes, views and ratings are shown on every card before the viewer presses play.
          await ensureLikeCounts(catalogFs, fs, regionAllowedAssets).catch(() => null);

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
              ...channelPriceLabel(priceCtx, ch),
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
                ...titleStatsFromAsset(asset),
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
          // The producer's name as viewers know it: the saved producer name, else their channel.
          const producerNameOf = (asset: Record<string, unknown>, channelId: string): string => {
            const saved = asset["producerName"];
            if (typeof saved === "string" && saved.trim()) return saved.trim();
            const channel = titleChannelTitle(channelId) ?? "BQ SQWAD TV";
            return channel.replace(/\s+Titles$/i, "") || "BQ SQWAD TV";
          };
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
              ...titleStatsFromAsset(asset),
              producerName: producerNameOf(asset, channelId),
              backdropUrl:
                typeof asset["backdropUrl"] === "string" &&
                /^https:\/\//i.test(asset["backdropUrl"])
                  ? asset["backdropUrl"]
                  : null,
              trailerUrl: hasTrailer(asset) ? trailerPath(asset.__id) : null,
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

          // Top Rated (PLAN.md §6b): real star ratings, newer titles favoured, at least
          // `topRatedMinRatings` ratings (Zillionaire → Search Tuning) before a title is ranked.
          const homeItems = playableAssets.map(toHomeItem);
          const topRated = rankTopRated(homeItems, {
            minRatings: discovery.topRatedMinRatings,
            limit: 20,
          });

          // Spotlight card (PLAN.md §6a): promoted titles first — Zillionaire hero slots, then
          // producers' live paid promotions, then titles the Zillionaire marked featured — then
          // the highest-rated titles. Only titles this viewer may watch are included.
          const byId = new Map(homeItems.map((item) => [item.id, item]));
          const spotlightIds: Array<{ id: string; promoted: boolean }> = [];
          const addSpotlight = (id: unknown, promoted: boolean) => {
            if (typeof id !== "string" || !byId.has(id)) return;
            if (spotlightIds.some((entry) => entry.id === id)) return;
            spotlightIds.push({ id, promoted });
          };
          for (const slot of heroSlots)
            if (slot.targetType === "title") addSpotlight(slot.targetId, true);
          const nowMs = Date.now();
          for (const campaign of promoCampaigns) {
            if (!isProducerPromotion(campaign) || !isCampaignLive(campaign, nowMs)) continue;
            const paused = Array.isArray(campaign["pausedCountries"])
              ? (campaign["pausedCountries"] as unknown[])
              : [];
            if (viewerCountry && paused.includes(viewerCountry)) continue;
            addSpotlight(campaign["assetId"], true);
          }
          for (const asset of playableAssets)
            if (asset["featured"] === true) addSpotlight(asset.__id, true);
          for (const item of topRated) addSpotlight(item.id, false);
          const spotlight = spotlightIds.slice(0, 10).map(({ id, promoted }) => ({
            ...byId.get(id)!,
            promoted,
          }));

          // Processing progress is a Zillionaire concern (see /zillionaire/processing); viewers
          // only ever see finished titles. The empty list keeps older app builds compatible.
          const preparing: never[] = [];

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
              spotlight,
              topRated,
              topRatedMinRatings: discovery.topRatedMinRatings,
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
      }),
    },
  },
});
