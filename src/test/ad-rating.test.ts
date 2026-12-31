import { describe, expect, it } from "vitest";
import { readAdRating, storedAdRating } from "@/lib/ad-rating";
import { adultForAds } from "@/lib/server/api";

const yearsAgo = (years: number) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  return d.toISOString().slice(0, 10);
};

describe("ad age ratings", () => {
  it("reads stored ratings, treating unrated ads as all ages", () => {
    expect(readAdRating(undefined)).toBe("all");
    expect(readAdRating("G")).toBe("all");
    expect(readAdRating("18")).toBe("18");
    expect(readAdRating("18+")).toBe("18");
    expect(storedAdRating("18")).toBe("18");
    expect(storedAdRating("all")).toBe("G");
  });

  it("lets viewers who are 18+ by their registration date of birth see 18 ads", () => {
    expect(adultForAds(null)).toBe(false);
    expect(adultForAds({ profileComplete: true, dateOfBirth: yearsAgo(25) })).toBe(true);
    expect(adultForAds({ profileComplete: true, dateOfBirth: yearsAgo(16) })).toBe(false);
    expect(adultForAds({ profileComplete: false, dateOfBirth: yearsAgo(25) })).toBe(false);
    expect(
      adultForAds({ profileComplete: true, dateOfBirth: yearsAgo(25), kidsSafeMode: true }),
    ).toBe(false);
  });
});
