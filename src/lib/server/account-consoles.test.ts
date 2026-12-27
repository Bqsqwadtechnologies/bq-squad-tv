import { describe, expect, it } from "vitest";
import { getAccountConsoles } from "@/lib/server/account-consoles";
import type { Firestore } from "@/lib/server/firebase-admin";

function fakeFs(docs: Record<string, Record<string, unknown>>): Firestore {
  return { getDoc: async (path: string) => docs[path] ?? null } as unknown as Firestore;
}

describe("account search consoles", () => {
  it("reports an account with every console", async () => {
    const fs = fakeFs({
      "adAccounts/u1": {
        status: "VERIFIED",
        balanceMinor: 500000,
        currency: "NGN",
        business: { businessName: "Ade Foods" },
      },
      "producers/u1": {
        verificationStatus: "approved",
        planStatus: "ACTIVE",
        earningsBalanceByCurrency: { NGN: 120000, USD: "bad" },
      },
      "providerUsers/u1": { providerId: "p9", status: "ACTIVE" },
      "providers/p9": { name: "Nollywood Studios" },
    });
    expect(await getAccountConsoles(fs, "u1")).toEqual({
      ads: { status: "VERIFIED", balanceMinor: 500000, currency: "NGN", businessName: "Ade Foods" },
      producer: {
        verificationStatus: "APPROVED",
        planStatus: "ACTIVE",
        earningsBalanceByCurrency: { NGN: 120000 },
      },
      provider: { providerId: "p9", providerName: "Nollywood Studios", status: "ACTIVE" },
    });
  });

  it("reports a plain viewer with none", async () => {
    expect(await getAccountConsoles(fakeFs({}), "u2")).toEqual({
      ads: null,
      producer: null,
      provider: null,
    });
  });
});
