import { describe, expect, it } from "vitest";
import { decodeFields, decodeValue, type Firestore, type FirestoreWrite } from "./firebase-admin";
import { isAdSuitableForViewer } from "./ads-policy";
import { creditAdsDeposit, signViewToken, verifyViewToken, viewerKeyFor } from "./ads-account";
import {
  audienceAllows,
  budgetHoldMinor,
  isCampaignLive,
  minDepositMinor,
  reserveCampaignBudget,
  closeCampaignWithRefund,
  lockCampaignPrices,
  MICRO,
  perViewMicro,
  readPlacementConfig,
  readPriceConfig,
  recordSelfServeClick,
  recordSelfServeView,
  refundableMinor,
  viewPriceMicro,
} from "./self-serve-ads";

/** In-memory Firestore that applies transaction writes the way Firestore does. */
function fakeFirestore(initial: Record<string, Record<string, unknown>>) {
  const docs = new Map(Object.entries(structuredClone(initial)));
  const prefix = "projects/p/databases/(default)/documents/";
  const fs = {
    docName: (path: string) => prefix + path,
    async getDoc(path: string) {
      return docs.get(path) ?? null;
    },
    async transact<T>(
      paths: string[],
      fn: (
        d: Array<Record<string, unknown> | null>,
      ) => Promise<{ result: T; writes: FirestoreWrite[] }>,
    ) {
      const { result, writes } = await fn(paths.map((p) => structuredClone(docs.get(p) ?? null)));
      for (const write of writes) {
        if ("update" in write) {
          const path = write.update.name.slice(prefix.length);
          if (write.currentDocument?.exists === false && docs.has(path)) throw new Error("exists");
          const fields = decodeFields(write.update.fields);
          if (write.updateMask) {
            const current = { ...(docs.get(path) ?? {}) };
            for (const key of write.updateMask.fieldPaths) current[key] = fields[key];
            docs.set(path, current);
          } else docs.set(path, fields);
        } else if ("transform" in write) {
          const path = write.transform.document.slice(prefix.length);
          const current = { ...(docs.get(path) ?? {}) };
          for (const t of write.transform.fieldTransforms) {
            current[t.fieldPath] =
              Number(current[t.fieldPath] ?? 0) + Number(decodeValue(t.increment!));
          }
          docs.set(path, current);
        }
      }
      return result;
    },
  };
  return { fs: fs as unknown as Firestore, docs };
}

const prices = readPriceConfig(null);

function activeCampaign(overrides: Record<string, unknown> = {}) {
  return {
    selfServe: true,
    status: "ACTIVE",
    title: "Sale",
    advertiserUid: "adv",
    currency: "NGN",
    viewsTarget: 3,
    budgetHeldMinor: 300, // ₦3.00 = 3 views at ₦1
    spentMicro: 0,
    refundedMinor: 0,
    territoryCodes: ["NG", "GH"],
    lockedPrices: {
      walletCurrency: "NGN",
      perCountryMicro: { NG: 100 * MICRO, GH: 50 * MICRO },
      defaultMicro: 0,
    },
    ...overrides,
  };
}

describe("BQ SQWAD Ads pricing", () => {
  it("turns a price per 1,000 views into an exact per-view price", () => {
    // ₦1,000 per 1,000 views = ₦1 (100 kobo) per view.
    expect(perViewMicro(100_000, "NGN", "NGN", {})).toBe(100 * MICRO);
    // $3 per 1,000 views paid from a naira wallet at ₦1,500 / $1 = ₦4.50 per view.
    expect(perViewMicro(300, "USD", "NGN", { USD: 1, NGN: 1500 })).toBe(450 * MICRO);
  });

  it("refuses to guess when an exchange rate is missing", () => {
    expect(() => perViewMicro(300, "USD", "NGN", {})).toThrow(/exchange rate/);
  });

  it("holds enough budget for every view at the highest country price", async () => {
    const locked = await lockCampaignPrices(null, prices, "banner", ["NG", "US"], "NGN", {
      USD: 1,
      NGN: 1500,
    });
    expect(locked.perCountryMicro["NG"]).toBe(100 * MICRO);
    expect(locked.perCountryMicro["US"]).toBe(450 * MICRO);
    expect(budgetHoldMinor(locked, 1000)).toBe(450_000);
  });

  it("charges unlisted countries the default price only for worldwide ads", () => {
    const worldwide = activeCampaign({
      territoryCodes: [],
      lockedPrices: { walletCurrency: "NGN", perCountryMicro: { NG: 5 }, defaultMicro: 7 },
    });
    expect(viewPriceMicro(worldwide, "FR")).toBe(7);
    expect(viewPriceMicro(activeCampaign(), "FR")).toBeNull();
  });

  it("reads saved config safely and keeps defaults for bad values", () => {
    const config = readPriceConfig({
      minViews: -5,
      countries: { ng: { currency: "NGN", bannerCpmMinor: 5, videoCpmMinor: 9 } },
    });
    expect(config.minViews).toBe(100);
    expect(config.countries["NG"]?.bannerCpmMinor).toBe(5);
    expect(readPlacementConfig({ home_banner: { anchor: "sideways" } }).home_banner.anchor).toBe(
      "middle",
    );
  });
});

describe("BQ SQWAD Ads country rules", () => {
  const base = { category: "retail", ageRating: "G" };
  it("never shows a worldwide ad without an ARCON certificate in Nigeria", () => {
    const campaign = { ...base, territoryCodes: [], excludedTerritoryCodes: ["NG"] };
    expect(isAdSuitableForViewer(campaign, false, "NG")).toBe(false);
    expect(isAdSuitableForViewer(campaign, false, "")).toBe(false);
    expect(isAdSuitableForViewer(campaign, false, "GH")).toBe(true);
  });
});

describe("BQ SQWAD Ads charging", () => {
  it("charges each counted view at the viewer's country price", async () => {
    const { fs, docs } = fakeFirestore({ "adCampaigns/c1": activeCampaign() });
    const outcome = await recordSelfServeView(fs, {
      campaignId: "c1",
      viewerKey: "v1",
      country: "GH",
      prices,
    });
    expect(outcome).toMatchObject({ charged: true, costMicro: 50 * MICRO });
    const campaign = docs.get("adCampaigns/c1")!;
    expect(campaign["chargedViews"]).toBe(1);
    expect(campaign["spentMicro"]).toBe(50 * MICRO);
    expect(campaign["viewsByCountry"]).toEqual({ GH: 1 });
  });

  it("does not charge the same viewer twice inside the cooldown", async () => {
    const { fs, docs } = fakeFirestore({ "adCampaigns/c1": activeCampaign() });
    const now = new Date("2026-12-20T10:00:00Z");
    await recordSelfServeView(fs, {
      campaignId: "c1",
      viewerKey: "v1",
      country: "NG",
      prices,
      now,
    });
    const again = await recordSelfServeView(fs, {
      campaignId: "c1",
      viewerKey: "v1",
      country: "NG",
      prices,
      now: new Date(now.getTime() + 60_000),
    });
    expect(again).toEqual({ charged: false, reason: "repeat_view" });
    expect(docs.get("adCampaigns/c1")!["chargedViews"]).toBe(1);
    expect(docs.get("adCampaigns/c1")!["impressions"]).toBe(2);
  });

  it("does not charge advertisers for their own views or untargeted countries", async () => {
    const { fs } = fakeFirestore({ "adCampaigns/c1": activeCampaign() });
    expect(
      await recordSelfServeView(fs, { campaignId: "c1", viewerKey: "adv", country: "NG", prices }),
    ).toEqual({ charged: false, reason: "own_ad" });
    expect(
      await recordSelfServeView(fs, { campaignId: "c1", viewerKey: "v2", country: "US", prices }),
    ).toEqual({ charged: false, reason: "country_not_targeted" });
  });

  it("never charges a stopped ad", async () => {
    const { fs, docs } = fakeFirestore({ "adCampaigns/c1": activeCampaign({ status: "STOPPED" }) });
    expect(
      await recordSelfServeView(fs, { campaignId: "c1", viewerKey: "v1", country: "NG", prices }),
    ).toEqual({ charged: false, reason: "inactive" });
    expect(docs.get("adCampaigns/c1")!["spentMicro"]).toBe(0);
  });

  it("finishes the ad at its view target and refunds what is left", async () => {
    const { fs, docs } = fakeFirestore({
      "adCampaigns/c1": activeCampaign(),
      "adAccounts/adv": { balanceMinor: 0 },
    });
    for (const [uid, country] of [
      ["a", "GH"],
      ["b", "GH"],
      ["c", "GH"],
    ] as const) {
      await recordSelfServeView(fs, { campaignId: "c1", viewerKey: uid, country, prices });
    }
    const campaign = docs.get("adCampaigns/c1")!;
    expect(campaign["status"]).toBe("COMPLETED");
    expect(campaign["chargedViews"]).toBe(3);
    // Held ₦3.00, spent 3 x ₦0.50 = ₦1.50, so ₦1.50 comes back.
    expect(campaign["refundedMinor"]).toBe(150);
    expect(docs.get("adAccounts/adv")!["balanceMinor"]).toBe(150);
  });

  it("stopping refunds the unspent budget once and stops charging", async () => {
    const { fs, docs } = fakeFirestore({
      "adCampaigns/c1": activeCampaign({ spentMicro: 100 * MICRO }),
      "adAccounts/adv": { balanceMinor: 10 },
    });
    const result = await closeCampaignWithRefund(fs, "c1", "STOPPED", { uid: "adv" }, ["ACTIVE"]);
    expect(result.refundedMinor).toBe(200);
    expect(docs.get("adAccounts/adv")!["balanceMinor"]).toBe(210);
    expect(refundableMinor(docs.get("adCampaigns/c1")!)).toBe(0);
    await expect(
      closeCampaignWithRefund(fs, "c1", "STOPPED", { uid: "adv" }, ["ACTIVE"]),
    ).rejects.toThrow(/already stopped/);
  });

  it("counts taps per country", async () => {
    const { fs, docs } = fakeFirestore({ "adCampaigns/c1": activeCampaign() });
    await recordSelfServeClick(fs, "c1", "NG");
    expect(docs.get("adCampaigns/c1")!["clicks"]).toBe(1);
    expect(docs.get("adCampaigns/c1")!["clicksByCountry"]).toEqual({ NG: 1 });
  });
});

describe("BQ SQWAD Ads account", () => {
  it("asks for the US$1 minimum in each advertiser's own currency", () => {
    const rates = { USD: 1, NGN: 1500, GHS: 15.2, JPY: 150 };
    expect(minDepositMinor(prices, "USD", rates)).toBe(100);
    expect(minDepositMinor(prices, "NGN", rates)).toBe(150_000); // ₦1,500
    expect(minDepositMinor(prices, "GHS", rates)).toBe(1_600); // rounded up to GH₵16
    expect(minDepositMinor(prices, "JPY", rates)).toBe(150); // no minor unit
  });

  it("reserves the budget from the ads account, never from the viewing wallet", async () => {
    const { fs, docs } = fakeFirestore({
      "adCampaigns/c1": activeCampaign({
        status: "AWAITING_FUNDS",
        budgetHeldMinor: 0,
        budgetRequiredMinor: 300,
      }),
      "adAccounts/adv": { balanceMinor: 500, currency: "NGN", status: "VERIFIED" },
      "wallets/adv": { balanceMinor: 9_999 },
    });
    await reserveCampaignBudget(fs, "c1", "adv");
    expect(docs.get("adAccounts/adv")!["balanceMinor"]).toBe(200);
    expect(docs.get("wallets/adv")!["balanceMinor"]).toBe(9_999);
    expect(docs.get("adCampaigns/c1")!["status"]).toBe("PENDING_REVIEW");
    expect(docs.get("adCampaigns/c1")!["budgetHeldMinor"]).toBe(300);
    await expect(reserveCampaignBudget(fs, "c1", "adv")).rejects.toThrow(/already been sent/);
  });

  it("keeps an ad waiting when the ads balance is too low", async () => {
    const { fs, docs } = fakeFirestore({
      "adCampaigns/c1": activeCampaign({
        status: "AWAITING_FUNDS",
        budgetHeldMinor: 0,
        budgetRequiredMinor: 300,
      }),
      "adAccounts/adv": { balanceMinor: 299, currency: "NGN", status: "VERIFIED" },
    });
    await expect(reserveCampaignBudget(fs, "c1", "adv")).rejects.toThrow(/too low/);
    expect(docs.get("adAccounts/adv")!["balanceMinor"]).toBe(299);
    expect(docs.get("adCampaigns/c1")!["status"]).toBe("AWAITING_FUNDS");
  });

  it("does not send ads for approval until the ads account is approved", async () => {
    const { fs, docs } = fakeFirestore({
      "adCampaigns/c1": activeCampaign({
        status: "AWAITING_FUNDS",
        budgetHeldMinor: 0,
        budgetRequiredMinor: 300,
      }),
      "adAccounts/adv": { balanceMinor: 5_000, currency: "NGN", status: "PENDING_VERIFICATION" },
    });
    await expect(reserveCampaignBudget(fs, "c1", "adv")).rejects.toThrow(/must be approved/);
    expect(docs.get("adAccounts/adv")!["balanceMinor"]).toBe(5_000);
    expect(docs.get("adCampaigns/c1")!["status"]).toBe("AWAITING_FUNDS");
  });

  it("credits a Paystack ads deposit to the ads account exactly once", async () => {
    const ref = "BQAD_abcdef123456";
    const { fs, docs } = fakeFirestore({
      [`payments/paystack_${ref}`]: {
        uid: "adv",
        paymentType: "ads_deposit",
        provider: "paystack",
        amountMinor: 150_000,
        creditMinor: 100,
        currency: "NGN",
        accountCurrency: "USD",
        status: "pending",
      },
      "adAccounts/adv": { balanceMinor: 0, currency: "USD" },
    });
    const first = await creditAdsDeposit(fs, {
      reference: ref,
      uid: "adv",
      amountMinor: 150_000,
      currency: "NGN",
    });
    expect(first).toEqual({ credited: true, balanceMinor: 100 });
    const again = await creditAdsDeposit(fs, {
      reference: ref,
      uid: "adv",
      amountMinor: 150_000,
      currency: "NGN",
    });
    expect(again.credited).toBe(false);
    expect(docs.get("adAccounts/adv")!["balanceMinor"]).toBe(100);
    await expect(
      creditAdsDeposit(fs, {
        reference: ref,
        uid: "someone-else",
        amountMinor: 150_000,
        currency: "NGN",
      }),
    ).rejects.toThrow(/does not match/);
  });

  it("returns leftover money to the ads account when the budget runs out", async () => {
    const { fs, docs } = fakeFirestore({
      "adCampaigns/c1": activeCampaign({ budgetHeldMinor: 120, viewsTarget: 100 }),
      "adAccounts/adv": { balanceMinor: 0 },
    });
    await recordSelfServeView(fs, { campaignId: "c1", viewerKey: "a", country: "GH", prices });
    await recordSelfServeView(fs, { campaignId: "c1", viewerKey: "b", country: "GH", prices });
    const campaign = docs.get("adCampaigns/c1")!;
    expect(campaign["status"]).toBe("COMPLETED");
    expect(docs.get("adAccounts/adv")!["balanceMinor"]).toBe(20);
  });
});

describe("BQ SQWAD Ads showing rules", () => {
  it("shows to everyone unless the Zillionaire narrows the audience", () => {
    expect(audienceAllows({}, false)).toBe(true);
    expect(audienceAllows({ audience: "signed_in" }, false)).toBe(false);
    expect(audienceAllows({ audience: "signed_out" }, true)).toBe(false);
  });

  it("disappears on its end date", () => {
    const now = Date.parse("2026-12-20T10:00:00Z");
    expect(isCampaignLive(activeCampaign({ endsAt: "2026-12-21T00:00:00Z" }), now)).toBe(true);
    expect(isCampaignLive(activeCampaign({ endsAt: "2026-12-19T00:00:00Z" }), now)).toBe(false);
  });

  it("does not show or charge in a country the Zillionaire switched off", async () => {
    const closed = readPriceConfig({
      countries: { NG: { currency: "NGN", bannerCpmMinor: 1, videoCpmMinor: 1, enabled: false } },
    });
    const { fs } = fakeFirestore({ "adCampaigns/c1": activeCampaign() });
    expect(
      await recordSelfServeView(fs, {
        campaignId: "c1",
        viewerKey: "v",
        country: "NG",
        prices: closed,
      }),
    ).toEqual({
      charged: false,
      reason: "country_closed",
    });
    expect(viewPriceMicro(activeCampaign({ pausedCountries: ["GH"] }), "GH")).toBeNull();
  });
});

describe("BQ SQWAD Ads view tokens", () => {
  const secret = "x".repeat(40);
  const claims = {
    c: "ss_1",
    v: "anon_1",
    k: "NG",
    s: "home_banner",
    p: "web" as const,
    t: 1_000_000,
  };

  it("accepts a real token and rejects a changed one", async () => {
    const token = await signViewToken(claims, secret);
    expect(await verifyViewToken(token, 1_005_000, secret)).toEqual(claims);
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...claims, k: "US" })).toString("base64url");
    await expect(verifyViewToken(`${forged}.${signature}`, 1_005_000, secret)).rejects.toThrow(
      /could not be confirmed/,
    );
    await expect(verifyViewToken(`${payload}.${signature}x`, 1_005_000, secret)).rejects.toThrow();
  });

  it("refuses views reported too fast or too late", async () => {
    const token = await signViewToken(claims, secret);
    await expect(verifyViewToken(token, 1_000_100, secret)).rejects.toThrow(
      /too early or too late/,
    );
    await expect(verifyViewToken(token, 1_000_000 + 31 * 60_000, secret)).rejects.toThrow(
      /too early or too late/,
    );
  });

  it("gives signed-out visitors a private, stable key", async () => {
    const request = new Request("https://x.test", {
      headers: { "cf-connecting-ip": "1.2.3.4", "user-agent": "UA" },
    });
    const a = await viewerKeyFor(request, null, secret);
    expect(a).toMatch(/^anon_/);
    expect(a).not.toContain("1.2.3.4");
    expect(await viewerKeyFor(request, null, secret)).toBe(a);
    expect(await viewerKeyFor(request, "uid1", secret)).toBe("uid1");
  });
});
