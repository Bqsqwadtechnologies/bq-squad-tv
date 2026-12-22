import { describe, expect, it } from "vitest";
import { getPaystackTopup } from "@/lib/server/paystack";
import { STANDARD_GOOGLE_PLAY_TOPUPS, getGooglePlayProducts } from "@/lib/server/google-play";

describe("website and Android payment product configuration", () => {
  it("accepts only configured integer-kobo Paystack top-ups", () => {
    const config = {
      walletTopups: {
        starter: { amountMinor: 50000, creditMinor: 50000 },
        invalid: { amountMinor: 1.5, creditMinor: 10 },
      },
    };
    expect(getPaystackTopup(config, "starter")).toEqual({
      amountMinor: 50000,
      displayAmountMinor: 50000,
      creditMinor: 50000,
    });
    expect(() => getPaystackTopup(config, "missing")).toThrow();
    expect(() => getPaystackTopup(config, "invalid")).toThrow();
  });

  it("exposes only active, well-formed Google Play consumables", () => {
    const products = getGooglePlayProducts({
      googlePlayProducts: [
        {
          productId: "wallet_100",
          title: "Wallet 100",
          credits: 100,
          creditMinor: 10000,
          active: true,
        },
        { productId: "disabled", title: "Disabled", credits: 10, creditMinor: 1000, active: false },
        { productId: "bad_amount", title: "Bad", credits: 10, creditMinor: 10.5, active: true },
      ],
    });
    expect(products.filter((item) => !item.productId.startsWith("bq_topup_"))).toEqual([
      {
        productId: "wallet_100",
        title: "Wallet 100",
        description: "",
        credits: 100,
        creditMinor: 10000,
        currency: "NGN",
        active: true,
      },
    ]);
  });

  it("offers the standard naira top-ups, smallest first, when pricing is not configured", () => {
    const products = getGooglePlayProducts({});
    expect(products.map((item) => [item.productId, item.creditMinor])).toEqual([
      ["bq_topup_30", 3000],
      ["bq_topup_50", 5000],
      ["bq_topup_100", 10000],
      ["bq_topup_200", 20000],
      ["bq_topup_300", 30000],
      ["bq_topup_500", 50000],
      ["bq_topup_1000", 100000],
      ["bq_topup_2000", 200000],
      ["bq_topup_5000", 500000],
      ["bq_topup_10000", 1000000],
      ["bq_topup_20000", 2000000],
      ["bq_topup_50000", 5000000],
      ["bq_topup_100000", 10000000],
    ]);
  });

  it("lets pricing config override or hide a standard top-up", () => {
    const products = getGooglePlayProducts({
      googlePlayProducts: [{ ...STANDARD_GOOGLE_PLAY_TOPUPS[3], active: false }],
    });
    expect(products.some((item) => item.productId === "bq_topup_200")).toBe(false);
    expect(products).toHaveLength(STANDARD_GOOGLE_PLAY_TOPUPS.length - 1);
  });

  it("does not offer naira-only top-ups to wallets in other currencies", () => {
    expect(getGooglePlayProducts({}, "USD")).toEqual([]);
  });
});
