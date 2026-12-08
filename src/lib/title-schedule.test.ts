import { describe, expect, it } from "vitest";
import {
  isReleased,
  normalizeScheduledPublishAt,
  scheduledPublishAtSchema,
  scheduleProblem,
} from "./title-schedule";

describe("title schedule", () => {
  const now = new Date("2026-12-08T10:00:00Z");

  it("treats titles without a schedule as released", () => {
    expect(isReleased({}, now.getTime())).toBe(true);
    expect(isReleased({ scheduledPublishAt: null }, now.getTime())).toBe(true);
  });

  it("hides titles until their go-live time", () => {
    const asset = { scheduledPublishAt: "2026-12-08T12:00:00.000Z" };
    expect(isReleased(asset, now.getTime())).toBe(false);
    expect(isReleased(asset, Date.parse("2026-12-08T12:00:00Z"))).toBe(true);
  });

  it("normalizes blank values to null", () => {
    expect(normalizeScheduledPublishAt("")).toBeNull();
    expect(normalizeScheduledPublishAt("  ")).toBeNull();
    expect(normalizeScheduledPublishAt(undefined)).toBeUndefined();
  });

  it("rejects past and far-future times", () => {
    expect(scheduleProblem("2026-12-01T00:00:00Z", now)).toMatch(/already passed/);
    expect(scheduleProblem("2028-12-01T00:00:00Z", now)).toMatch(/one year/);
    expect(scheduleProblem("2026-12-09T00:00:00Z", now)).toBeNull();
  });

  it("schema accepts blank and future times", () => {
    const schema = scheduledPublishAtSchema();
    expect(schema.parse("")).toBeNull();
    expect(schema.parse(undefined)).toBeUndefined();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(schema.parse(future)).toBe(future);
    expect(schema.safeParse("2000-01-01T00:00:00Z").success).toBe(false);
  });
});
