import { describe, expect, it } from "vitest";
import { adminCreditAdsAccount } from "@/lib/server/ads-account";
import type { Firestore } from "@/lib/server/firebase-admin";

function fakeFs(docs: Record<string, Record<string, unknown> | null>) {
  const writes: unknown[] = [];
  const fs = {
    docName: (p: string) => `projects/x/databases/(default)/documents/${p}`,
    transact: async (
      paths: string[],
      fn: (
        d: Array<Record<string, unknown> | null>,
      ) => Promise<{ result: unknown; writes: unknown[] }>,
    ) => {
      const out = await fn(paths.map((p) => docs[p] ?? null));
      writes.push(...out.writes);
      return out.result;
    },
  } as unknown as Firestore;
  return { fs, writes };
}

const base = {
  reason: "bank transfer",
  requestId: "zc_test_12345",
  actorUid: "admin",
  actorEmail: null,
};

describe("adminCreditAdsAccount", () => {
  it("adds the amount to the ads balance and writes a ledger line", async () => {
    const { fs, writes } = fakeFs({
      "adAccounts/u1": { balanceMinor: 500, totalDepositedMinor: 500, currency: "NGN" },
    });
    const r = await adminCreditAdsAccount(fs, { ...base, uid: "u1", amountMinor: 1000 });
    expect(r).toEqual({ credited: true, balanceMinor: 1500, currency: "NGN" });
    expect(writes).toHaveLength(2);
  });

  it("never credits the same request twice", async () => {
    const { fs, writes } = fakeFs({
      "adAccounts/u1": { balanceMinor: 1500, currency: "NGN" },
      "adLedger/admin_credit_zc_test_12345": { kind: "admin_credit" },
    });
    const r = await adminCreditAdsAccount(fs, { ...base, uid: "u1", amountMinor: 1000 });
    expect(r.credited).toBe(false);
    expect(writes).toHaveLength(0);
  });

  it("rejects zero, negative and missing accounts", async () => {
    const { fs } = fakeFs({});
    await expect(
      adminCreditAdsAccount(fs, { ...base, uid: "u1", amountMinor: 0 }),
    ).rejects.toThrow();
    await expect(
      adminCreditAdsAccount(fs, { ...base, uid: "u1", amountMinor: 10 }),
    ).rejects.toThrow(/not found/);
  });
});
