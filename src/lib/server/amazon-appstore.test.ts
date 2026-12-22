import { afterEach, describe, expect, it, vi } from "vitest";
import { amazonRvsUrl, verifyAmazonReceipt } from "./amazon-appstore";

const ok = (body: Record<string, unknown>, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

const receipt = {
  productId: "bq_topup_500",
  productType: "CONSUMABLE",
  receiptId: "receipt-123456",
  cancelDate: null,
  purchaseDate: 1,
  quantity: 1,
  testTransaction: false,
};
const input = { amazonUserId: "user-1", receiptId: "receipt-123456", productId: "bq_topup_500" };

afterEach(() => {
  delete process.env["AMAZON_APPSTORE_SHARED_SECRET"];
  delete process.env["AMAZON_RVS_SANDBOX"];
});

describe("Amazon Appstore receipts", () => {
  it("builds production and sandbox RVS URLs", () => {
    expect(
      amazonRvsUrl({ sharedSecret: "s", amazonUserId: "u=", receiptId: "r", sandbox: false }),
    ).toBe(
      "https://appstore-sdk.amazon.com/version/1.0/verifyReceiptId/developer/s/user/u%3D/receiptId/r",
    );
    expect(
      amazonRvsUrl({ sharedSecret: "s", amazonUserId: "u", receiptId: "r", sandbox: true }),
    ).toContain("amazon.com/sandbox/version/1.0/");
  });

  it("refuses when the shared secret is missing", async () => {
    await expect(verifyAmazonReceipt(input, ok(receipt))).rejects.toMatchObject({
      code: "AMAZON_NOT_CONFIGURED",
    });
  });

  it("accepts a valid consumable receipt", async () => {
    process.env["AMAZON_APPSTORE_SHARED_SECRET"] = "secret";
    await expect(verifyAmazonReceipt(input, ok(receipt))).resolves.toMatchObject({
      productId: "bq_topup_500",
    });
  });

  it("rejects another product, cancelled, test and invalid receipts", async () => {
    process.env["AMAZON_APPSTORE_SHARED_SECRET"] = "secret";
    await expect(
      verifyAmazonReceipt(input, ok({ ...receipt, productId: "bq_topup_200" })),
    ).rejects.toMatchObject({
      code: "AMAZON_PRODUCT_MISMATCH",
    });
    await expect(
      verifyAmazonReceipt(input, ok({ ...receipt, cancelDate: 5 })),
    ).rejects.toMatchObject({
      code: "AMAZON_PURCHASE_CANCELLED",
    });
    await expect(
      verifyAmazonReceipt(input, ok({ ...receipt, testTransaction: true })),
    ).rejects.toMatchObject({
      code: "AMAZON_TEST_PURCHASE",
    });
    await expect(verifyAmazonReceipt(input, ok({}, 400))).rejects.toMatchObject({
      code: "AMAZON_RECEIPT_INVALID",
    });
  });
});
