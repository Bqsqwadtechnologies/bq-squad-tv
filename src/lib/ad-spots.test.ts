import { describe, expect, it } from "vitest";
import { DEFAULT_AD_SPOTS, numberSpots, readAdSpots, spotsAt } from "./ad-spots";

describe("ad places", () => {
  it("starts with 10 places on the website and 10 in the app", () => {
    expect(DEFAULT_AD_SPOTS.filter((s) => s.platform === "web")).toHaveLength(10);
    expect(DEFAULT_AD_SPOTS.filter((s) => s.platform === "android")).toHaveLength(10);
    expect(readAdSpots(undefined)).toBe(DEFAULT_AD_SPOTS);
  });

  it("cleans saved places", () => {
    const spots = readAdSpots([
      { id: "a", platform: "android", page: "live_tv", kind: "video", position: 99 },
      { id: "a", platform: "web", page: "home", kind: "banner", position: 1 },
      { id: "b", platform: "web", page: "nowhere", kind: "banner", position: 1 },
    ]);
    expect(spots).toHaveLength(1);
    // Live TV has no rows, so a video place there becomes a banner at the last gap.
    expect(spots[0]).toMatchObject({ kind: "banner", position: 2, enabled: true });
  });

  it("numbers places so each shows its own ads", () => {
    const numbered = numberSpots(DEFAULT_AD_SPOTS, "android");
    const banners = numbered.filter((s) => s.kind === "banner");
    expect(banners.map((s) => s.place)).toEqual(banners.map((_, i) => i));
    expect(new Set(banners.map((s) => s.places))).toEqual(new Set([banners.length]));
  });

  it("moves places the page lacks to the next place it has", () => {
    const spots = [{ position: 0 }, { position: 2 }, { position: 5 }];
    expect(spotsAt(spots, 0, [0, 3])).toEqual([{ position: 0 }]);
    expect(spotsAt(spots, 3, [0, 3])).toEqual([{ position: 2 }, { position: 5 }]);
    expect(spotsAt(spots, 1, [0, 3])).toEqual([]);
  });
});
