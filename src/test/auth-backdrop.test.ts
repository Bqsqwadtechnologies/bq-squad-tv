import { describe, expect, it } from "vitest";
import {
  buildAuthBackdrop,
  isBackdropEligible,
  normalizeAuthBackdropSettings,
  DEFAULT_AUTH_BACKDROP_SETTINGS,
} from "@/lib/server/auth-backdrop";
import { DEFAULT_TRENDING_CONFIG } from "@/lib/server/trending";
import { isAdultOnlyRating } from "@/lib/server/content-rating";

const now = Date.parse("2026-12-01T00:00:00Z");

function asset(id: string, extra: Record<string, unknown> = {}) {
  return {
    __id: id,
    title: "Title " + id,
    posterUrl: `https://cdn.example/${id}.jpg`,
    publishedAt: "2026-11-20T00:00:00Z",
    averageStars: 0,
    ratingCount: 0,
    ...extra,
  };
}

describe("sign-in poster wall", () => {
  it("puts picked titles first, then mixes top-rated and trending without repeats", () => {
    const assets = [
      asset("pick"),
      asset("top1", { averageStars: 4.9, ratingCount: 40 }),
      asset("top2", { averageStars: 4.5, ratingCount: 30 }),
      asset("hot1", { watchMinutes: 9000, uniqueViewers: 800 }),
      asset("hot2", { watchMinutes: 5000, uniqueViewers: 300 }),
    ];
    const items = buildAuthBackdrop(
      assets,
      { ...DEFAULT_AUTH_BACKDROP_SETTINGS, titleIds: ["pick", "missing"] },
      { trendingConfig: DEFAULT_TRENDING_CONFIG, minRatings: 10, now, limit: 5 },
    );
    expect(items[0]).toMatchObject({ id: "pick", source: "picked" });
    const ids = items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["top1", "hot1"]));
    expect(items.find((item) => item.id === "top1")?.source).toBe("top_rated");
    expect(items.find((item) => item.id === "hot1")?.source).toBe("trending");
    // Only poster, title and rating details leave the server.
    expect(Object.keys(items[0] ?? {}).sort()).toEqual(
      ["averageStars", "id", "posterUrl", "ratingCount", "source", "title"].sort(),
    );
  });

  it("uses only picks when both automatic lists are off", () => {
    const items = buildAuthBackdrop(
      [asset("a"), asset("b", { averageStars: 5, ratingCount: 50 })],
      { enabled: true, titleIds: ["a"], includeTopRated: false, includeTrending: false },
      { trendingConfig: DEFAULT_TRENDING_CONFIG, now },
    );
    expect(items.map((item) => item.id)).toEqual(["a"]);
  });

  it("fills a young catalogue with the newest titles", () => {
    const items = buildAuthBackdrop([asset("x"), asset("y")], DEFAULT_AUTH_BACKDROP_SETTINGS, {
      trendingConfig: DEFAULT_TRENDING_CONFIG,
      now,
    });
    expect(items).toHaveLength(2);
  });

  it("never shows adult-only titles or titles without a safe poster", () => {
    expect(isAdultOnlyRating("18+")).toBe(true);
    expect(isAdultOnlyRating("PG-13")).toBe(false);
    const live = { contentStatus: "published", status: "ready" };
    const base = asset("z", live);
    expect(isBackdropEligible(base, "NG", now)).toBe(true);
    expect(isBackdropEligible({ ...base, adultOnly: true }, "NG", now)).toBe(false);
    expect(isBackdropEligible({ ...base, contentRating: "R" }, "NG", now)).toBe(false);
    expect(isBackdropEligible({ ...base, posterUrl: "http://insecure/x.jpg" }, "NG", now)).toBe(
      false,
    );
  });

  it("normalizes stored settings safely", () => {
    expect(normalizeAuthBackdropSettings(null)).toEqual(DEFAULT_AUTH_BACKDROP_SETTINGS);
    const s = normalizeAuthBackdropSettings({ titleIds: ["a", "a", " b ", 3], enabled: false });
    expect(s.titleIds).toEqual(["a", "b"]);
    expect(s.enabled).toBe(false);
  });
});
