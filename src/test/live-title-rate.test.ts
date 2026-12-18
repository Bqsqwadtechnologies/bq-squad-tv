import { describe, expect, it } from "vitest";
import { liveTitleRateMinor } from "@/lib/server/live-title-rate";

const pricing = {} as never;

describe("liveTitleRateMinor", () => {
  it("returns 0 when a title is made free", () => {
    expect(liveTitleRateMinor({ pricingMode: "free" }, pricing, "a", "c", "NGN")).toBe(0);
  });
  it("uses the new per-currency price set in Zillionaire", () => {
    expect(
      liveTitleRateMinor(
        { pricingMode: "per_minute", ratePerMinuteByCurrency: { NGN: 7500 } },
        pricing,
        "a",
        "c",
        "NGN",
      ),
    ).toBe(7500);
  });
  it("returns null when the price for that currency is unknown", () => {
    expect(
      liveTitleRateMinor({ ratePerMinuteByCurrency: { USD: 5 } }, pricing, "a", "c", "NGN"),
    ).toBeNull();
  });
});
