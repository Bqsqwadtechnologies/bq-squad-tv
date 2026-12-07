import { describe, expect, it } from "vitest";
import type { Firestore } from "@/lib/server/firebase-admin";
import { createRoleIsolationStore } from "./role-isolation-harness";
import {
  DEFAULT_REFERRAL_SETTINGS,
  REFERRAL_CODE_PATTERN,
  claimReferral,
  getOrCreateReferralProfile,
  normalizeReferralCode,
  rewardReferralAfterTopup,
  rewardReferralSafely,
} from "@/lib/server/referrals";

const NOW = new Date("2026-12-07T10:00:00.000Z");

function setup(extra: Record<string, Record<string, unknown>> = {}) {
  const { fs, store } = createRoleIsolationStore({
    "users/alice": { createdAt: "2026-01-01T00:00:00.000Z", status: "ACTIVE" },
    "users/bob": { createdAt: "2026-12-06T00:00:00.000Z", status: "ACTIVE" },
    ...extra,
  }) as unknown as { fs: Firestore; store: Map<string, Record<string, unknown>> };
  return { fs, store };
}

async function aliceInvitesBob(fs: Firestore) {
  const profile = await getOrCreateReferralProfile(fs, "alice");
  await claimReferral(fs, { uid: "bob", code: profile.code, now: NOW });
  return profile;
}

describe("referral codes", () => {
  it("creates one permanent, readable code per viewer", async () => {
    const { fs } = setup();
    const first = await getOrCreateReferralProfile(fs, "alice");
    const second = await getOrCreateReferralProfile(fs, "alice");
    expect(first.code).toMatch(REFERRAL_CODE_PATTERN);
    expect(second.code).toBe(first.code);
  });

  it("normalises typed codes and rejects malformed ones", () => {
    expect(normalizeReferralCode(" abcd-efgh ")).toBe("ABCDEFGH");
    expect(normalizeReferralCode("ABC")).toBeNull();
    expect(normalizeReferralCode("ABCDEFG0")).toBeNull();
  });
});

describe("claiming an invite", () => {
  it("links the new viewer to the referrer as pending", async () => {
    const { fs, store } = setup();
    await aliceInvitesBob(fs);
    expect(store.get("referrals/bob")).toMatchObject({ referrerUid: "alice", status: "pending" });
  });

  it("blocks self-referral, double claims, unknown codes and late claims", async () => {
    const { fs } = setup();
    const alice = await getOrCreateReferralProfile(fs, "alice");
    await expect(
      claimReferral(fs, { uid: "alice", code: alice.code, now: NOW }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/REFERRAL_(SELF|WINDOW_CLOSED)/),
    });
    await expect(
      claimReferral(fs, { uid: "bob", code: "ZZZZZZZZ", now: NOW }),
    ).rejects.toMatchObject({
      code: "REFERRAL_CODE_NOT_FOUND",
    });
    await claimReferral(fs, { uid: "bob", code: alice.code, now: NOW });
    await expect(
      claimReferral(fs, { uid: "bob", code: alice.code, now: NOW }),
    ).rejects.toMatchObject({
      code: "REFERRAL_ALREADY_CLAIMED",
    });
  });

  it("refuses codes added after the viewer's first top-up", async () => {
    const { fs } = setup({
      "ledger/topup_1": { uid: "bob", kind: "wallet_topup", amountMinor: 100_000 },
    });
    const alice = await getOrCreateReferralProfile(fs, "alice");
    await expect(
      claimReferral(fs, { uid: "bob", code: alice.code, now: NOW }),
    ).rejects.toMatchObject({
      code: "REFERRAL_AFTER_TOPUP",
    });
  });

  it("refuses codes once the programme is paused", async () => {
    const { fs } = setup({
      "platformSettings/referrals": { ...DEFAULT_REFERRAL_SETTINGS, enabled: false },
    });
    const alice = await getOrCreateReferralProfile(fs, "alice");
    await expect(
      claimReferral(fs, { uid: "bob", code: alice.code, now: NOW }),
    ).rejects.toMatchObject({
      code: "REFERRALS_PAUSED",
    });
  });
});

describe("rewards after a top-up", () => {
  const topup = { uid: "bob", walletCurrency: "NGN", reference: "ps_1" };

  it("pays both sides once, with ledger entries, after a qualifying top-up", async () => {
    const { fs, store } = setup({
      "wallets/alice": { balanceMinor: 1_000, currency: "NGN" },
      "wallets/bob": { balanceMinor: 60_000, currency: "NGN" },
    });
    await aliceInvitesBob(fs);
    const outcome = await rewardReferralAfterTopup(fs, { ...topup, creditMinor: 60_000 });
    expect(outcome).toBe("rewarded");
    expect(store.get("wallets/alice")?.["balanceMinor"]).toBe(
      1_000 + DEFAULT_REFERRAL_SETTINGS.referrerRewardMinor,
    );
    expect(store.get("wallets/bob")?.["balanceMinor"]).toBe(
      60_000 + DEFAULT_REFERRAL_SETTINGS.refereeRewardMinor,
    );
    expect(store.get("ledger/referral_bob_referrer")).toMatchObject({
      uid: "alice",
      kind: "referral_reward",
    });
    expect(store.get("ledger/referral_bob_referee")).toMatchObject({
      uid: "bob",
      kind: "referral_welcome_bonus",
    });
    expect(store.get("referrals/bob")?.["status"]).toBe("rewarded");

    // Paystack can deliver both the verify call and the webhook: no double payment.
    expect(await rewardReferralAfterTopup(fs, { ...topup, creditMinor: 60_000 })).toBe(
      "already_settled",
    );
    expect(store.get("wallets/alice")?.["balanceMinor"]).toBe(
      1_000 + DEFAULT_REFERRAL_SETTINGS.referrerRewardMinor,
    );
  });

  it("waits when the top-up is below the minimum or in another currency", async () => {
    const { fs, store } = setup();
    await aliceInvitesBob(fs);
    expect(await rewardReferralAfterTopup(fs, { ...topup, creditMinor: 100 })).toBe(
      "not_qualifying",
    );
    expect(
      await rewardReferralAfterTopup(fs, { ...topup, walletCurrency: "USD", creditMinor: 900_000 }),
    ).toBe("not_qualifying");
    expect(store.get("referrals/bob")?.["status"]).toBe("pending");
    expect(store.has("ledger/referral_bob_referrer")).toBe(false);
  });

  it("does nothing for viewers who joined without an invite", async () => {
    const { fs } = setup();
    expect(await rewardReferralAfterTopup(fs, { ...topup, creditMinor: 900_000 })).toBe("none");
  });

  it("skips the referrer's reward once they reach the cap but still welcomes the friend", async () => {
    const { fs, store } = setup({
      "platformSettings/referrals": { ...DEFAULT_REFERRAL_SETTINGS, maxRewardsPerReferrer: 1 },
    });
    await aliceInvitesBob(fs);
    store.set("referralProfiles/alice", {
      ...store.get("referralProfiles/alice"),
      rewardedCount: 1,
    });
    expect(await rewardReferralAfterTopup(fs, { ...topup, creditMinor: 60_000 })).toBe("rewarded");
    expect(store.has("ledger/referral_bob_referrer")).toBe(false);
    expect(store.has("ledger/referral_bob_referee")).toBe(true);
    expect(store.get("referrals/bob")?.["referrerSkippedReason"]).toBe("referrer_cap_reached");
  });

  it("never lets a referral failure break the payment", async () => {
    const { fs } = setup();
    const broken = {
      ...fs,
      getDoc: () => Promise.reject(new Error("boom")),
    } as unknown as Firestore;
    expect(await rewardReferralSafely(broken, { ...topup, creditMinor: 60_000 })).toBe("error");
  });
});
