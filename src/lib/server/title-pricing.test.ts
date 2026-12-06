import { describe, expect, it } from "vitest";
import { buildTitlePricing, parseBasePriceUsdMinor } from "./title-pricing";

describe("buildTitlePricing", () => {
  it("makes every currency free when the title is free", () => {
    const pricing = buildTitlePricing("free", 0, {});
    expect(pricing.pricingMode).toBe("free");
    expect(Object.keys(pricing.ratePerMinuteByCurrency)).toEqual(
      expect.arrayContaining(["USD", "NGN", "GBP"]),
    );
    expect(Object.values(pricing.ratePerMinuteByCurrency).every((v) => v === 0)).toBe(true);
  });

  it("converts one US price per minute into every currency", () => {
    const pricing = buildTitlePricing("per_minute", 5, {});
    expect(pricing.ratePerMinuteByCurrency["USD"]).toBe(5);
    expect(pricing.ratePerMinuteByCurrency["NGN"]).toBe(7750); // ₦77.50 per minute
    expect(pricing.ratePerMinuteByCurrency["JPY"]).toBe(8); // ¥8 per minute (no minor unit)
  });

  it("applies each region's percentage", () => {
    const pricing = buildTitlePricing("per_minute", 10, {
      countryRules: {
        GB: {
          countryCode: "GB",
          currency: "GBP",
          mode: "percent_adjustment",
          adjustmentPercent: 20,
          enabled: true,
        },
        NG: {
          countryCode: "NG",
          currency: "NGN",
          mode: "percent_adjustment",
          adjustmentPercent: -50,
          enabled: true,
        },
      },
    });
    expect(pricing.ratePerMinuteByCurrency["GBP"]).toBe(9); // 7.9p * 1.2
    expect(pricing.ratePerMinuteByCurrency["NGN"]).toBe(7750); // 15500 * 0.5
    expect(pricing.ratePerMinuteByCountry["GB"]).toBe(9);
    expect(pricing.regions.find((r) => r.currency === "GBP")?.adjustmentPercent).toBe(20);
  });

  it("never makes a paid title free in a cheap region", () => {
    const pricing = buildTitlePricing("per_minute", 1, {
      countryRules: {
        GB: {
          countryCode: "GB",
          currency: "GBP",
          mode: "percent_adjustment",
          adjustmentPercent: -99,
          enabled: true,
        },
      },
    });
    expect(pricing.ratePerMinuteByCurrency["GBP"]).toBe(1);
  });

  it("rejects prices outside $0.01 to $50.00", () => {
    expect(() => parseBasePriceUsdMinor(0)).toThrow();
    expect(() => parseBasePriceUsdMinor(1.5)).toThrow();
    expect(() => parseBasePriceUsdMinor(5001)).toThrow();
    expect(parseBasePriceUsdMinor(5)).toBe(5);
  });
});
