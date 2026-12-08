import { describe, expect, it } from "vitest";
import { ApiError, type Firestore } from "@/lib/server/firebase-admin";
import {
  creditPaystackPayment,
  getPaystackTopup,
  getPaystackCheckoutTopup,
} from "@/lib/server/paystack";

function fakeFirestore(
  documents: Record<string, Record<string, unknown> | null>,
  capture: { writes: unknown[] },
): Firestore {
  return {
    docName: (path: string) => path,
    transact: async (
      paths: string[],
      callback: (docs: Array<Record<string, unknown> | null>) => unknown,
    ) => {
      const docs = paths.map((path) => documents[path] ?? null);
      const outcome = (await callback(docs)) as { result: unknown; writes: unknown[] };
      capture.writes = outcome.writes;
      return outcome.result;
    },
  } as unknown as Firestore;
}

describe("Paystack wallet credit validation", () => {
  const input = {
    reference: "BQTV_1234567890abcdef",
    uid: "viewer-1",
    amountMinor: 50000,
    creditMinor: 50000,
    email: "viewer@example.com",
  };

  it("refuses to credit without an original payment record", async () => {
    const capture = { writes: [] as unknown[] };
    const fs = fakeFirestore({}, capture);
    await expect(creditPaystackPayment(fs, input)).rejects.toMatchObject({
      code: "PAYMENT_NOT_FOUND",
    });
  });

  it("rejects a payment record belonging to another user", async () => {
    const capture = { writes: [] as unknown[] };
    const fs = fakeFirestore(
      {
        ["payments/paystack_" + input.reference]: {
          uid: "someone-else",
          reference: input.reference,
          provider: "paystack",
          amountMinor: input.amountMinor,
          creditMinor: input.creditMinor,
          status: "pending",
        },
      },
      capture,
    );
    await expect(creditPaystackPayment(fs, input)).rejects.toBeInstanceOf(ApiError);
  });

  it("credits only the amount recorded for a pending payment", async () => {
    const capture = { writes: [] as unknown[] };
    const fs = fakeFirestore(
      {
        ["payments/paystack_" + input.reference]: {
          uid: input.uid,
          reference: input.reference,
          provider: "paystack",
          amountMinor: input.amountMinor,
          creditMinor: input.creditMinor,
          status: "pending",
        },
      },
      capture,
    );
    const result = await creditPaystackPayment(fs, input);
    expect(result).toEqual({ credited: true, balanceMinor: input.creditMinor });
    expect(capture.writes).toHaveLength(3);
  });

  it("does not allow a USD payment to credit an NGN wallet", async () => {
    const capture = { writes: [] as unknown[] };
    const fs = fakeFirestore(
      {
        ["payments/paystack_" + input.reference]: {
          uid: input.uid,
          reference: input.reference,
          provider: "paystack",
          amountMinor: input.amountMinor,
          creditMinor: input.creditMinor,
          currency: "USD",
          status: "pending",
        },
        ["wallets/" + input.uid]: { balanceMinor: 1000, currency: "NGN" },
      },
      capture,
    );
    await expect(creditPaystackPayment(fs, { ...input, currency: "USD" })).rejects.toMatchObject({
      code: "WALLET_CURRENCY_MISMATCH",
    });
    expect(capture.writes).toHaveLength(0);
  });

  it("does not reuse NGN kobo top-up prices for USD accounts", () => {
    const config = { walletTopups: { starter: { amountMinor: 50000, creditMinor: 50000 } } };
    expect(() => getPaystackTopup(config, "starter", "USD")).toThrow(
      expect.objectContaining({ code: "TOPUP_UNAVAILABLE" }),
    );
  });

  it("converts default top-up packages into supported local wallet currencies", () => {
    expect(getPaystackTopup({}, "ngn_500", "USD")).toEqual({
      amountMinor: 32,
      displayAmountMinor: 32,
      creditMinor: 32,
    });
    expect(getPaystackTopup({}, "ngn_500", "GHS")).toEqual({
      amountMinor: 490,
      displayAmountMinor: 490,
      creditMinor: 490,
    });
    expect(getPaystackTopup({}, "ngn_500", "XOF")).toEqual({
      amountMinor: 19500,
      displayAmountMinor: 195,
      creditMinor: 195,
    });
  });

  it("normalizes XOF's Paystack API subunits for wallet display", () => {
    const config = {
      walletTopupsByCurrency: { XOF: { starter: { amountMinor: 10000, creditMinor: 100 } } },
    };
    expect(getPaystackTopup(config, "starter", "XOF")).toEqual({
      amountMinor: 10000,
      displayAmountMinor: 100,
      creditMinor: 100,
    });
    const invalid = {
      walletTopupsByCurrency: { XOF: { starter: { amountMinor: 10001, creditMinor: 100 } } },
    };
    expect(() => getPaystackTopup(invalid, "starter", "XOF")).toThrow();
  });

  it("uses the currency-specific configured top-up price", () => {
    const config = {
      walletTopups: { starter: { amountMinor: 50000, creditMinor: 50000 } },
      walletTopupsByCurrency: {
        USD: { starter: { amountMinor: 499, creditMinor: 499 } },
      },
    };
    expect(getPaystackTopup(config, "starter", "USD")).toEqual({
      amountMinor: 499,
      displayAmountMinor: 499,
      creditMinor: 499,
    });
  });

  it("charges naira for wallet currencies Paystack cannot take while retaining local credit", () => {
    const offer = getPaystackCheckoutTopup({}, "ngn_500", "EUR");
    expect(offer.currency).toBe("NGN");
    expect(offer.walletCurrency).toBe("EUR");
    expect(offer.converted).toBe(true);
    expect(offer.creditMinor).toBe(30);
    expect(offer.displayAmountMinor).toBe(30);
    expect(offer.amountMinor).toBeGreaterThan(30);
  });

  it("charges naira wallets in naira without conversion", () => {
    const offer = getPaystackCheckoutTopup({}, "ngn_500", "NGN");
    expect(offer.currency).toBe("NGN");
    expect(offer.converted).toBe(false);
    expect(offer.creditMinor).toBe(offer.amountMinor);
  });

  it("keeps native USD checkout for USD wallets", () => {
    const offer = getPaystackCheckoutTopup({}, "ngn_500", "USD");
    expect(offer.currency).toBe("USD");
    expect(offer.walletCurrency).toBe("USD");
    expect(offer.converted).toBe(false);
  });

  it("credits an EUR wallet from a verified USD Paystack payment without changing wallet currency", async () => {
    const capture = { writes: [] as unknown[] };
    const convertedInput = {
      ...input,
      amountMinor: 33,
      creditMinor: 30,
      currency: "USD",
      walletCurrency: "EUR",
    };
    const fs = fakeFirestore(
      {
        ["payments/paystack_" + input.reference]: {
          uid: input.uid,
          reference: input.reference,
          provider: "paystack",
          amountMinor: 33,
          creditMinor: 30,
          currency: "USD",
          walletCurrency: "EUR",
          status: "pending",
        },
        ["wallets/" + input.uid]: { balanceMinor: 100, currency: "EUR" },
      },
      capture,
    );
    const result = await creditPaystackPayment(fs, convertedInput);
    expect(result).toEqual({ credited: true, balanceMinor: 130 });
    expect(capture.writes).toHaveLength(3);
    expect(JSON.stringify(capture.writes)).toContain("EUR");
    expect(JSON.stringify(capture.writes)).toContain("USD");
  });

  it("does not credit an already credited payment again", async () => {
    const capture = { writes: [] as unknown[] };
    const fs = fakeFirestore(
      {
        ["payments/paystack_" + input.reference]: {
          uid: input.uid,
          reference: input.reference,
          provider: "paystack",
          amountMinor: input.amountMinor,
          creditMinor: input.creditMinor,
          status: "credited",
        },
      },
      capture,
    );
    const result = await creditPaystackPayment(fs, input);
    expect(result.credited).toBe(false);
    expect(capture.writes).toHaveLength(0);
  });
});
