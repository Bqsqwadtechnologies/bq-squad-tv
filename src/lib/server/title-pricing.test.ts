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
    expect(pricing.ratePerMinuteByCurrency["JPY"]).toBe(7.75); // ¥7.75 per minute, decimals kept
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
    expect(pricing.ratePerMinuteByCurrency["GBP"]).toBeCloseTo(9.48, 8); // 7.9p * 1.2, decimals kept
    expect(pricing.ratePerMinuteByCurrency["NGN"]).toBe(7750); // 15500 * 0.5
    expect(pricing.ratePerMinuteByCountry["GB"]).toBeCloseTo(9.48, 8);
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
    // Fractions of a penny are kept, but the price never drops to zero.
    expect(pricing.ratePerMinuteByCurrency["GBP"]).toBeCloseTo(0.0079, 8);
    expect(pricing.ratePerMinuteByCurrency["GBP"]).toBeGreaterThan(0);
  });

  it("accepts up to eight decimals of a dollar and rejects prices outside $0.00000001 to $50.00", () => {
    expect(() => parseBasePriceUsdMinor(0)).toThrow();
    expect(parseBasePriceUsdMinor(1.5)).toBe(1.5);
    expect(parseBasePriceUsdMinor(0.000001)).toBe(0.000001); // $0.00000001
    expect(() => parseBasePriceUsdMinor(5001)).toThrow();
    expect(parseBasePriceUsdMinor(5)).toBe(5);
  });
});
