import { describe, expect, it } from "vitest";
import {
  convertRateMinor,
  viewerMinimumBalanceMinor,
  viewerRateMinor,
} from "@/lib/server/live-title-rate";

const rates = { USD: 1, NGN: 1500, GBP: 0.8, JPY: 150 };
const pricing = {} as never;

describe("prices in the viewer's own currency", () => {
  it("converts a naira-only price for a viewer abroad instead of reading it as dollars", () => {
    const asset = { currency: "NGN", ratePerMinuteMinor: 5000 }; // ₦50 a minute
    const usd = viewerRateMinor({
      asset,
      pricing,
      assetId: "a",
      channelId: "c",
      currency: "USD",
      rates,
    });
    expect(usd?.rateMinor).toBeCloseTo(3.3333, 3); // about $0.033
    expect(usd?.convertedFrom).toBe("NGN");
    const jpy = viewerRateMinor({
      asset,
      pricing,
      assetId: "a",
      channelId: "c",
      currency: "JPY",
      rates,
    });
    expect(jpy?.rateMinor).toBeCloseTo(5, 5); // ¥5 (yen has no minor unit)
  });

  it("uses a price set for the viewer's currency as it is", () => {
    const asset = {
      currency: "NGN",
      ratePerMinuteMinor: 5000,
      ratePerMinuteByCurrency: { GBP: 4 },
    };
    const gbp = viewerRateMinor({
      asset,
      pricing,
      assetId: "a",
      channelId: "c",
      currency: "GBP",
      rates,
    });
    expect(gbp).toEqual({ rateMinor: 4, currency: "GBP", convertedFrom: null });
  });

  it("converts saved minimums and otherwise needs only one minute of balance", () => {
    expect(
      viewerMinimumBalanceMinor({
        asset: { currency: "NGN", minimumBalanceMinor: 15000 },
        pricing,
        currency: "USD",
        rateMinor: 3.33,
        rates,
      }),
    ).toBe(10); // ₦150 is $0.10, not $1.50
    expect(
      viewerMinimumBalanceMinor({ asset: {}, pricing, currency: "USD", rateMinor: 3.33, rates }),
    ).toBe(4);
  });

  it("returns null when a rate is missing", () => {
    expect(convertRateMinor(100, "NGN", "XYZ", rates)).toBeNull();
  });
});
