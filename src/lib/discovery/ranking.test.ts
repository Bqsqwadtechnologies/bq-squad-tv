import { describe, expect, it } from "vitest";
import { isRankable, rankTopRated, topRatedScore } from "./ranking";

const now = Date.parse("2026-12-29T00:00:00Z");
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();

describe("top-rated ranking", () => {
  it("needs at least 10 ratings by default", () => {
    expect(isRankable({ averageStars: 5, ratingCount: 1 })).toBe(false);
    expect(isRankable({ averageStars: 5, ratingCount: 9 })).toBe(false);
    expect(isRankable({ averageStars: 4, ratingCount: 10 })).toBe(true);
    expect(isRankable({ averageStars: 4, ratingCount: 3 }, 3)).toBe(true);
  });

  it("puts a well-rated new release above an older title with the same rating", () => {
    const ranked = rankTopRated(
      [
        { id: "old", averageStars: 4.6, ratingCount: 400, publishedAt: daysAgo(500) },
        { id: "new", averageStars: 4.6, ratingCount: 40, publishedAt: daysAgo(10) },
      ],
      { now },
    );
    expect(ranked.map((t) => t.id)).toEqual(["new", "old"]);
    expect(ranked[0]?.rank).toBe(1);
  });

  it("still lets a much better older title beat a weak new one", () => {
    const ranked = rankTopRated(
      [
        { id: "weakNew", averageStars: 3.2, ratingCount: 30, publishedAt: daysAgo(2) },
        { id: "greatOld", averageStars: 4.9, ratingCount: 300, publishedAt: daysAgo(200) },
      ],
      { now },
    );
    expect(ranked.map((t) => t.id)).toEqual(["greatOld", "weakNew"]);
  });

  it("caps the age penalty and ignores bad numbers", () => {
    const veryOld = topRatedScore(
      { averageStars: 5, ratingCount: 1000, publishedAt: daysAgo(5000) },
      now,
    );
    const old = topRatedScore(
      { averageStars: 5, ratingCount: 1000, publishedAt: daysAgo(600) },
      now,
    );
    expect(veryOld).toBe(old);
    expect(topRatedScore({ averageStars: Number.NaN, ratingCount: -4 }, now)).toBeLessThan(3);
  });
});
