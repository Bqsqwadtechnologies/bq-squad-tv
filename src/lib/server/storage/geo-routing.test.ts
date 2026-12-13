import { describe, expect, it } from "vitest";
import { getRegionDistanceRank, pickDestination, type StorageCandidate } from "./routing";

function candidate(id: string, region: string | null, extra: Partial<StorageCandidate> = {}) {
  return {
    id,
    priority: 1,
    purpose: "source_media",
    usageBytes: 0,
    softCapBytes: 100,
    healthStatus: "healthy",
    mode: "active",
    configured: true,
    egressHeadroomBytes: 100,
    egressCircuitBreakerBytes: 0,
    accountGroup: id,
    accountGroupUsedBytes: 0,
    accountGroupCapBytes: 100,
    region,
    ...extra,
  } satisfies StorageCandidate;
}

const pool = [
  candidate("b2-frankfurt", "eu-central-003"),
  candidate("b2-us-east", "us-east-005"),
  candidate("b2-us-west", "us-west-004"),
];

describe("geo-proximity storage routing", () => {
  it("ranks regions by distance for each uploader area", () => {
    expect(getRegionDistanceRank("eu-central-003", "NG")).toBe(1);
    expect(getRegionDistanceRank("africa-south1", "GH")).toBe(1);
    expect(getRegionDistanceRank("us-east-005", "GB")).toBe(2);
    expect(getRegionDistanceRank("us-west-004", "DE")).toBe(3);
    expect(getRegionDistanceRank("us-east-005", "US")).toBe(1);
    expect(getRegionDistanceRank("us-west-004", "CA")).toBe(1);
    expect(getRegionDistanceRank("eu-central-003", "US")).toBe(2);
    expect(getRegionDistanceRank("us-east-005", "BR")).toBe(1);
    expect(getRegionDistanceRank("us-west-004", "BR")).toBe(2);
    expect(getRegionDistanceRank("eu-central-003", "BR")).toBe(3);
  });

  it("uses a neutral rank when country or region is unknown", () => {
    expect(getRegionDistanceRank("eu-central-003", null)).toBe(2);
    expect(getRegionDistanceRank("eu-central-003", "XX1")).toBe(2);
    expect(getRegionDistanceRank(null, "NG")).toBe(2);
    expect(getRegionDistanceRank("eu-central-003", "JP")).toBe(2);
  });

  it("sends African and European uploads to Frankfurt", () => {
    expect(pickDestination(pool, 1, "source_media", 0, "NG")!.id).toBe("b2-frankfurt");
    expect(pickDestination(pool, 1, "source_media", 7, "FR")!.id).toBe("b2-frankfurt");
  });

  it("sends Americas uploads to the US", () => {
    const usPicks = new Set(
      [0, 1, 2, 3].map((cursor) => pickDestination(pool, 1, "source_media", cursor, "US")!.id),
    );
    expect(usPicks).toEqual(new Set(["b2-us-east", "b2-us-west"]));
    expect(pickDestination(pool, 1, "source_media", 3, "BR")!.id).toBe("b2-us-east");
  });

  it("falls back to the next-nearest region when the nearest bucket is full or unhealthy", () => {
    const degraded = [
      candidate("b2-frankfurt", "eu-central-003", { usageBytes: 100 }),
      candidate("b2-us-east", "us-east-005"),
      candidate("b2-us-west", "us-west-004"),
    ];
    expect(pickDestination(degraded, 1, "source_media", 0, "KE")!.id).toBe("b2-us-east");
    const unhealthy = degraded.map((item) =>
      item.id === "b2-us-east" ? { ...item, healthStatus: "unhealthy" } : item,
    );
    expect(pickDestination(unhealthy, 1, "source_media", 0, "KE")!.id).toBe("b2-us-west");
  });

  it("keeps priority groups ahead of region", () => {
    const prioritized = [
      candidate("b2-frankfurt", "eu-central-003", { priority: 2 }),
      candidate("b2-us-west", "us-west-004", { priority: 1 }),
    ];
    expect(pickDestination(prioritized, 1, "source_media", 0, "NG")!.id).toBe("b2-us-west");
  });

  it("keeps plain round-robin when the uploader country is unknown", () => {
    const picks = [0, 1, 2].map((cursor) => pickDestination(pool, 1, "source_media", cursor)!.id);
    expect(new Set(picks).size).toBe(3);
  });
});
