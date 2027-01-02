import { describe, expect, it } from "vitest";
import { toContinueWatchingItem } from "@/lib/continue-watching";

describe("Continue Watching entries from saved resume positions", () => {
  it("turns a saved position into a progress entry", () => {
    expect(
      toContinueWatchingItem({
        titleId: "t1",
        title: "Film",
        positionSeconds: 300,
        durationSeconds: 1200,
        posterUrl: "https://cdn.example.com/p.jpg",
        updatedAt: "2027-01-02T00:00:00Z",
      }),
    ).toEqual({
      titleId: "t1",
      title: "Film",
      posterUrl: "https://cdn.example.com/p.jpg",
      positionSeconds: 300,
      durationSeconds: 1200,
      progressPercent: 25,
      updatedAt: "2027-01-02T00:00:00Z",
    });
  });

  it("skips broken rows", () => {
    expect(
      toContinueWatchingItem({ titleId: "", positionSeconds: 1, durationSeconds: 5 }),
    ).toBeNull();
    expect(
      toContinueWatchingItem({ titleId: "t", positionSeconds: 1, durationSeconds: 0 }),
    ).toBeNull();
  });

  it("caps progress below 100%", () => {
    expect(
      toContinueWatchingItem({ titleId: "t", positionSeconds: 999, durationSeconds: 1000 })
        ?.progressPercent,
    ).toBe(99);
  });
});
