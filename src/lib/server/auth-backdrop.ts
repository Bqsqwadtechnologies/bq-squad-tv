/**
 * Poster wall behind the sign-in and sign-up screens (website and Android).
 *
 * Visitors are not signed in yet, so only family-safe, published titles with a real
 * poster appear. Order: titles the Zillionaire picked, then top-rated, then trending,
 * with no repeats. Only the poster, title and star rating leave the server.
 */
import type { Firestore } from "./firebase-admin";
import { isAdultOnlyRating } from "./content-rating";
import { isPlaybackChannel, isTitleVisibleToViewers } from "./published-titles";
import { isAvailableInRegion } from "./region-availability";
import { calculateVodTrendingScore, type TrendingConfig } from "./trending";
import { rankTopRated, DEFAULT_TOP_RATED_MIN_RATINGS } from "@/lib/discovery/ranking";

export const AUTH_BACKDROP_SETTINGS_DOC = "platformSettings/authBackdrop";
/** Most titles the Zillionaire can pin to the wall. */
export const AUTH_BACKDROP_MAX_PICKS = 24;
/** Most posters sent to a visitor. */
export const AUTH_BACKDROP_MAX_ITEMS = 36;

export type AuthBackdropSource = "picked" | "top_rated" | "trending";

export type AuthBackdropItem = {
  id: string;
  title: string;
  posterUrl: string;
  averageStars: number;
  ratingCount: number;
  source: AuthBackdropSource;
};

export type AuthBackdropSettings = {
  enabled: boolean;
  titleIds: string[];
  includeTopRated: boolean;
  includeTrending: boolean;
};

export const DEFAULT_AUTH_BACKDROP_SETTINGS: AuthBackdropSettings = {
  enabled: true,
  titleIds: [],
  includeTopRated: true,
  includeTrending: true,
};

type Doc = Record<string, unknown> & { __id?: string };

export function normalizeAuthBackdropSettings(raw: unknown): AuthBackdropSettings {
  const doc = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const ids = Array.isArray(doc["titleIds"])
    ? doc["titleIds"].filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  return {
    enabled: doc["enabled"] !== false,
    titleIds: [...new Set(ids.map((id) => id.trim()))].slice(0, AUTH_BACKDROP_MAX_PICKS),
    includeTopRated: doc["includeTopRated"] !== false,
    includeTrending: doc["includeTrending"] !== false,
  };
}

/** A poster address a browser can load safely: https only. */
export function backdropPosterUrl(asset: Doc): string | null {
  for (const key of ["posterUrl", "thumbnailUrl"]) {
    const value = asset[key];
    if (typeof value === "string" && /^https:\/\//i.test(value.trim())) return value.trim();
  }
  return null;
}

/** True when a signed-out visitor in this country may see the title's poster. */
export function isBackdropEligible(asset: Doc, country: string, nowMs = Date.now()): boolean {
  if (!isTitleVisibleToViewers(asset, nowMs)) return false;
  if (asset["adultOnly"] === true) return false;
  if (isAdultOnlyRating(asset["contentRating"]) || isAdultOnlyRating(asset["ageRating"])) {
    return false;
  }
  if (!backdropPosterUrl(asset)) return false;
  const regions = asset["regionAvailability"];
  if (Array.isArray(regions)) {
    const list = regions.map((r) => String(r).toUpperCase());
    if (country && list.length > 0 && !list.includes("*") && !list.includes(country)) return false;
    return true;
  }
  return isAvailableInRegion(regions, country, nowMs);
}

function toItem(asset: Doc, source: AuthBackdropSource): AuthBackdropItem {
  const stars = Number(asset["averageStars"] || 0);
  return {
    id: String(asset.__id ?? asset["assetId"] ?? ""),
    title:
      typeof asset["title"] === "string" && asset["title"].trim() ? asset["title"] : "Untitled",
    posterUrl: backdropPosterUrl(asset) as string,
    averageStars: Number.isFinite(stars)
      ? Math.max(0, Math.min(5, Math.round(stars * 10) / 10))
      : 0,
    ratingCount: Math.max(0, Math.floor(Number(asset["ratingCount"] || 0))),
    source,
  };
}

/** Pure ordering step, kept separate so it can be tested without Firestore. */
export function buildAuthBackdrop(
  assets: Doc[],
  settings: AuthBackdropSettings,
  options: {
    trendingConfig?: TrendingConfig;
    minRatings?: number;
    limit?: number;
    now?: number;
  } = {},
): AuthBackdropItem[] {
  const limit = options.limit ?? AUTH_BACKDROP_MAX_ITEMS;
  const byId = new Map<string, Doc>();
  for (const asset of assets) {
    const id = String(asset.__id ?? asset["assetId"] ?? "");
    if (id) byId.set(id, { ...asset, __id: id });
  }
  const out: AuthBackdropItem[] = [];
  const seen = new Set<string>();
  const push = (asset: Doc | undefined, source: AuthBackdropSource) => {
    if (!asset || out.length >= limit) return;
    const id = String(asset.__id);
    if (seen.has(id)) return;
    seen.add(id);
    out.push(toItem(asset, source));
  };

  for (const id of settings.titleIds) push(byId.get(id), "picked");

  const pool = [...byId.values()];
  const remaining = () => limit - out.length;
  const sourcesLeft = Number(settings.includeTopRated) + Number(settings.includeTrending);
  // Share the free places fairly between top-rated and trending, then top up.
  const share = sourcesLeft > 0 ? Math.ceil(remaining() / sourcesLeft) : 0;

  const topRated = settings.includeTopRated
    ? rankTopRated(
        pool.map((asset) => ({
          asset,
          averageStars: Number(asset["averageStars"] || 0),
          ratingCount: Number(asset["ratingCount"] || 0),
          publishedAt: typeof asset["publishedAt"] === "string" ? asset["publishedAt"] : null,
        })),
        {
          minRatings: options.minRatings ?? DEFAULT_TOP_RATED_MIN_RATINGS,
          limit: pool.length,
          ...(options.now !== undefined ? { now: options.now } : {}),
        },
      ).map((row) => row.asset)
    : [];

  const trending =
    settings.includeTrending && options.trendingConfig
      ? pool
          .map((asset) => ({
            asset,
            score: calculateVodTrendingScore(
              {
                watchMinutesPast24h: Number(asset["watchMinutes"] || 0),
                uniqueViewersPast24h: Number(asset["uniqueViewers"] || 0),
                completionRate: Number(asset["completionRate"] || 0.6),
              },
              options.trendingConfig,
            ),
          }))
          .filter(
            (row) =>
              Number(row.asset["watchMinutes"] || 0) > 0 ||
              Number(row.asset["uniqueViewers"] || 0) > 0,
          )
          .sort((a, b) => b.score - a.score)
          .map((row) => row.asset)
      : [];

  // Alternate so both lists show up on the wall, each limited to its share first.
  let tr = 0;
  let tn = 0;
  let addedTop = 0;
  let addedTrend = 0;
  while (out.length < limit && (tr < topRated.length || tn < trending.length)) {
    const before = out.length;
    if (tr < topRated.length && addedTop < share) {
      push(topRated[tr++], "top_rated");
      if (out.length > before) addedTop += 1;
    }
    const mid = out.length;
    if (tn < trending.length && addedTrend < share) {
      push(trending[tn++], "trending");
      if (out.length > mid) addedTrend += 1;
    }
    if (addedTop >= share && addedTrend >= share) break;
    if (
      (tr >= topRated.length || addedTop >= share) &&
      (tn >= trending.length || addedTrend >= share)
    ) {
      break;
    }
  }
  // Fill any places one list could not use with the other list.
  while (out.length < limit && tr < topRated.length) push(topRated[tr++], "top_rated");
  while (out.length < limit && tn < trending.length) push(trending[tn++], "trending");

  // Still short (a young catalogue): newest published titles with a poster.
  if (out.length < limit && (settings.includeTopRated || settings.includeTrending)) {
    const newest = [...pool].sort((a, b) =>
      String(b["publishedAt"] ?? "").localeCompare(String(a["publishedAt"] ?? "")),
    );
    for (const asset of newest) {
      if (out.length >= limit) break;
      push(asset, Number(asset["ratingCount"] || 0) > 0 ? "top_rated" : "trending");
    }
  }
  return out;
}

/** Loads eligible titles and builds the wall for one visitor country. */
export async function loadAuthBackdrop(
  fs: Firestore,
  options: {
    country: string;
    settings: AuthBackdropSettings;
    trendingConfig: TrendingConfig;
    minRatings: number;
  },
): Promise<AuthBackdropItem[]> {
  if (!options.settings.enabled) return [];
  const [assets, channels] = await Promise.all([
    fs
      .query("contentAssets", {
        filters: [{ field: "contentStatus", op: "EQUAL", value: "published" }],
        limit: 500,
      })
      .catch(() => [] as Doc[]),
    fs
      .query("channels", {
        filters: [{ field: "published", op: "EQUAL", value: true }],
        limit: 300,
      })
      .catch(() => [] as Doc[]),
  ]);
  const channelById = new Map<string, Doc>();
  for (const ch of channels as Doc[]) if (ch.__id) channelById.set(String(ch.__id), ch);
  const missing = new Set<string>();
  for (const asset of assets as Doc[]) {
    const channelId = typeof asset["channelId"] === "string" ? asset["channelId"] : "";
    if (channelId && !channelById.has(channelId)) missing.add(channelId);
  }
  // Private library channels are not in the published list; read them one by one.
  await Promise.all(
    [...missing].slice(0, 50).map(async (id) => {
      const doc = await fs.getDoc("channels/" + id).catch(() => null);
      if (doc) channelById.set(id, doc as Doc);
    }),
  );
  const now = Date.now();
  const eligible = (assets as Doc[]).filter((asset) => {
    const channelId = typeof asset["channelId"] === "string" ? asset["channelId"] : "";
    if (!channelId || !isPlaybackChannel(channelById.get(channelId) ?? null)) return false;
    return isBackdropEligible(asset, options.country, now);
  });
  return buildAuthBackdrop(eligible, options.settings, {
    trendingConfig: options.trendingConfig,
    minRatings: options.minRatings,
    now,
  });
}
