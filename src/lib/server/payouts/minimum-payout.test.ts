import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAYOUT_RULES,
  getMinimumPayoutForCurrency,
  resolveMinimumPayout,
} from "@/lib/server/payouts/rules";
import type { Firestore } from "@/lib/server/firebase-admin";

const fs = {} as Firestore;

describe("producer withdrawal minimum", () => {
  it("defaults to US$500", () => {
    expect(DEFAULT_PAYOUT_RULES.minimumPayoutUSDMinor).toBe(50000);
  });

  it("converts the US$ minimum to the producer's currency and rounds up", async () => {
    const rates = async () => ({ USD: 1, NGN: 1612.37, KES: 129.4 });
    expect(await resolveMinimumPayout(fs, DEFAULT_PAYOUT_RULES, "USD", rates)).toBe(50000);
    expect(await resolveMinimumPayout(fs, DEFAULT_PAYOUT_RULES, "NGN", rates)).toBe(80618500);
    expect(await resolveMinimumPayout(fs, DEFAULT_PAYOUT_RULES, "KES", rates)).toBe(6470000);
  });

  it("follows an admin-configured minimum", async () => {
    const rules = { ...DEFAULT_PAYOUT_RULES, minimumPayoutUSDMinor: 20000 };
    const rates = async () => ({ USD: 1, GHS: 15 });
    expect(await resolveMinimumPayout(fs, rules, "GHS", rates)).toBe(300000);
  });

  it("falls back to the configured naira rate when no live rate is available", async () => {
    const failing = async () => {
      throw new Error("offline");
    };
    expect(await resolveMinimumPayout(fs, DEFAULT_PAYOUT_RULES, "NGN", failing)).toBe(
      getMinimumPayoutForCurrency(DEFAULT_PAYOUT_RULES, "NGN"),
    );
    expect(getMinimumPayoutForCurrency(DEFAULT_PAYOUT_RULES, "NGN")).toBe(75000000);
    await expect(resolveMinimumPayout(fs, DEFAULT_PAYOUT_RULES, "KES", failing)).rejects.toThrow();
  });
});
