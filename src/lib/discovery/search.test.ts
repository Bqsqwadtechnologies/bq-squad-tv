import { describe, expect, it } from "vitest";
import {
  expandQuery,
  normalizeSearch,
  rankSearchResults,
  searchWeekKey,
  type SearchRule,
} from "./search";

const titles = [
  { id: "a", title: "The Amazing Spider-Man", category: "Movies" },
  { id: "b", title: "Spider-Man", category: "Movies" },
  { id: "c", title: "Inspired", category: "Movies" },
  { id: "d", title: "Lagos Love", category: "Nollywood", genre: "Romance" },
  { id: "e", title: "Kings of Lagos", category: "Movies", castNames: ["Spike Ade"] },
];

const rule = (patch: Partial<SearchRule>): SearchRule => ({
  id: "r",
  queryTerm: "lagos",
  synonyms: [],
  pinnedAssetId: null,
  boostAssetIds: [],
  boostMultiplier: 1,
  hiddenAssetIds: [],
  active: true,
  ...patch,
});

describe("search ranking", () => {
  it("puts titles that start with the letters first", () => {
    expect(rankSearchResults(titles, "SPI").map((t) => t.id)).toEqual(["b", "a", "c", "e"]);
  });

  it("normalizes punctuation and accents", () => {
    expect(normalizeSearch("  Spíder-MAN!! ")).toBe("spider man");
  });

  it("applies synonyms, pins and hides", () => {
    const rules = [rule({ synonyms: ["Nollywood"], pinnedAssetId: "c", hiddenAssetIds: ["e"] })];
    expect(expandQuery("Lagos", rules)).toEqual(["lagos", "nollywood"]);
    expect(rankSearchResults(titles, "lagos", rules).map((t) => t.id)).toEqual(["c", "d"]);
  });

  it("ignores inactive rules and boosts titles", () => {
    expect(
      rankSearchResults(titles, "lagos", [rule({ active: false, hiddenAssetIds: ["e"] })]).length,
    ).toBe(2);
    const boosted = rankSearchResults(titles, "lagos", [
      rule({ boostAssetIds: ["e"], boostMultiplier: 2 }),
    ]);
    expect(boosted[0]?.id).toBe("e");
  });

  it("works out ISO weeks", () => {
    expect(searchWeekKey(new Date("2026-12-29T10:00:00Z"))).toBe("w202653");
    expect(searchWeekKey(new Date("2027-01-04T10:00:00Z"))).toBe("w202701");
  });
});
