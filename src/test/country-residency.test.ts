import { describe, expect, it } from "vitest";
import { advanceResidency, convertMinor, emptyResidency } from "@/lib/server/residency";
import { overallProgress } from "@/routes/api/public/v1/worker/jobs/$assetId/heartbeat";

const DAY = 24 * 60 * 60 * 1000;
const start = Date.parse("2026-12-01T10:00:00.000Z");

describe("3-day country residency", () => {
  it("sets the first detected country straight away", () => {
    const { next, switched } = advanceResidency(emptyResidency(), "NG", start);
    expect(switched).toBe(true);
    expect(next.confirmedCountry).toBe("NG");
  });

  it("switches after 3 steady days in the new country", () => {
    let r = advanceResidency(emptyResidency(), "NG", start).next;
    for (let day = 1; day < 4; day++) {
      r = advanceResidency(r, "GH", start + day * DAY).next;
      expect(r.confirmedCountry).toBe("NG");
    }
    const final = advanceResidency(r, "GH", start + 4 * DAY);
    expect(final.switched).toBe(true);
    expect(final.next.confirmedCountry).toBe("GH");
  });

  it("restarts the count when the old country is seen again", () => {
    let r = advanceResidency(emptyResidency(), "NG", start).next;
    r = advanceResidency(r, "GH", start + DAY).next;
    r = advanceResidency(r, "GH", start + 2 * DAY).next;
    r = advanceResidency(r, "NG", start + 3 * DAY).next;
    r = advanceResidency(r, "GH", start + 4 * DAY).next;
    const after = advanceResidency(r, "GH", start + 5 * DAY);
    expect(after.next.confirmedCountry).toBe("NG");
  });

  it("restarts the count after a long gap without sightings", () => {
    let r = advanceResidency(emptyResidency(), "NG", start).next;
    r = advanceResidency(r, "GH", start + DAY).next;
    const back = advanceResidency(r, "GH", start + 5 * DAY);
    expect(back.next.confirmedCountry).toBe("NG");
  });
});

describe("currency conversion", () => {
  it("converts minor units through USD rates", () => {
    expect(convertMinor(10_000, "USD", "NGN", { USD: 1, NGN: 1500 })).toBe(15_000_000);
  });
});

describe("processing progress", () => {
  it("maps worker stages onto one 0-100 bar and never goes backwards", () => {
    expect(overallProgress("download", 0, undefined)).toBe(0);
    const mid = overallProgress("encode", 50, undefined);
    expect(mid).toBeGreaterThan(15);
    expect(mid).toBeLessThan(85);
    expect(overallProgress("download", 10, mid)).toBe(mid);
    expect(overallProgress("verify", 100, mid)).toBeLessThanOrEqual(99);
  });
});

describe("phone number home country", () => {
  it("reads the country calling code of the account phone", async () => {
    const { phoneCountryFromProfile } = await import("../lib/server/residency");
    expect(phoneCountryFromProfile({ phone: "+234 803 123 4567" })).toBe("NG");
    expect(phoneCountryFromProfile({ phone: "00233241234567" })).toBe("GH");
    expect(phoneCountryFromProfile({ phoneNumber: "+447911123456" })).toBe("GB");
    // +1 is shared by many countries and local numbers have no country code.
    expect(phoneCountryFromProfile({ phone: "+12025550123" })).toBeNull();
    expect(phoneCountryFromProfile({ phone: "08031234567" })).toBeNull();
    expect(phoneCountryFromProfile(null)).toBeNull();
  });
});
