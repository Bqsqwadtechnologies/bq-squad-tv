import { ApiError, type Firestore, encodeFields } from "./firebase-admin";
import { requireCurrency } from "./currency";

/**
 * Amazon Appstore (Fire TV and Fire tablets) wallet top-ups through Amazon In-App Purchasing.
 * Packs reuse the Google Play product IDs as Amazon SKUs, so one price list serves both stores.
 * Every receipt is checked with Amazon's Receipt Verification Service (RVS) on the server.
 *
 * Needs AMAZON_APPSTORE_SHARED_SECRET (Amazon Developer Console → Shared Key).
 * Set AMAZON_RVS_SANDBOX=true only while testing with Amazon App Tester.
 */
const RVS_HOST = "https://appstore-sdk.amazon.com";

export type AmazonReceipt = {
  productId: string;
  productType: string;
  receiptId: string;
  cancelDate: number | null;
  purchaseDate: number | null;
  quantity: number;
  testTransaction: boolean;
};

export function amazonRvsUrl(input: {
  sharedSecret: string;
  amazonUserId: string;
  receiptId: string;
  sandbox: boolean;
}): string {
  const base = input.sandbox ? RVS_HOST + "/sandbox" : RVS_HOST;
  return (
    base +
    "/version/1.0/verifyReceiptId/developer/" +
    encodeURIComponent(input.sharedSecret) +
    "/user/" +
    encodeURIComponent(input.amazonUserId) +
    "/receiptId/" +
    encodeURIComponent(input.receiptId)
  );
}

export async function verifyAmazonReceipt(
  input: { amazonUserId: string; receiptId: string; productId: string },
  fetcher: typeof fetch = fetch,
): Promise<AmazonReceipt> {
  const sandbox = process.env["AMAZON_RVS_SANDBOX"] === "true";
  const sharedSecret = process.env["AMAZON_APPSTORE_SHARED_SECRET"] ?? "";
  if (!sharedSecret && !sandbox)
    throw new ApiError(
      503,
      "AMAZON_NOT_CONFIGURED",
      "Amazon purchase verification is not configured yet.",
    );
  let response: Response;
  try {
    response = await fetcher(
      amazonRvsUrl({
        sharedSecret: sharedSecret || "developerSecret",
        amazonUserId: input.amazonUserId,
        receiptId: input.receiptId,
        sandbox,
      }),
      { headers: { accept: "application/json" } },
    );
  } catch {
    throw new ApiError(503, "AMAZON_UNAVAILABLE", "Amazon is not reachable. Try again shortly.");
  }
  // RVS: 400 invalid receipt, 496 invalid shared secret, 497 invalid user, 500/410 retry later.
  if (response.status === 400 || response.status === 497)
    throw new ApiError(402, "AMAZON_RECEIPT_INVALID", "Amazon could not confirm this purchase.");
  if (response.status === 496)
    throw new ApiError(
      503,
      "AMAZON_NOT_CONFIGURED",
      "Amazon purchase verification is misconfigured.",
    );
  if (!response.ok)
    throw new ApiError(503, "AMAZON_UNAVAILABLE", "Amazon is not reachable. Try again shortly.");
  const body = (await response.json()) as Record<string, unknown>;
  const receipt: AmazonReceipt = {
    productId: typeof body["productId"] === "string" ? body["productId"] : "",
    productType: typeof body["productType"] === "string" ? body["productType"] : "",
    receiptId: typeof body["receiptId"] === "string" ? body["receiptId"] : input.receiptId,
    cancelDate: typeof body["cancelDate"] === "number" ? body["cancelDate"] : null,
    purchaseDate: typeof body["purchaseDate"] === "number" ? body["purchaseDate"] : null,
    quantity:
      typeof body["quantity"] === "number" && Number.isSafeInteger(body["quantity"])
        ? Math.max(1, body["quantity"])
        : 1,
    testTransaction: body["testTransaction"] === true,
  };
  if (receipt.productId !== input.productId)
    throw new ApiError(
      402,
      "AMAZON_PRODUCT_MISMATCH",
      "This Amazon receipt is for another product.",
    );
  if (receipt.productType !== "CONSUMABLE")
    throw new ApiError(
      402,
      "AMAZON_PRODUCT_TYPE",
      "Wallet top-ups must be consumable Amazon items.",
    );
  if (receipt.cancelDate !== null)
    throw new ApiError(402, "AMAZON_PURCHASE_CANCELLED", "This Amazon purchase was cancelled.");
  if (receipt.testTransaction && !sandbox)
    throw new ApiError(402, "AMAZON_TEST_PURCHASE", "Test purchases can't add real credit.");
  return receipt;
}

export async function receiptHash(receiptId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(receiptId));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Credits the wallet once per Amazon receipt, in one transaction with its payment and ledger rows. */
export async function creditAmazonPurchase(
  fs: Firestore,
  input: {
    uid: string;
    productId: string;
    receiptId: string;
    creditMinor: number;
    currency?: string;
  },
): Promise<{ credited: boolean; balanceMinor: number }> {
  if (!Number.isSafeInteger(input.creditMinor) || input.creditMinor < 1)
    throw new ApiError(400, "AMAZON_CREDIT_INVALID", "The configured purchase credit is invalid.");
  const currency = requireCurrency(input.currency ?? "NGN");
  const hash = await receiptHash(input.receiptId);
  const paymentPath = "payments/amazon_" + hash;
  const walletPath = "wallets/" + input.uid;
  const ledgerPath = "ledger/amazon_" + hash;
  return fs.transact<{ credited: boolean; balanceMinor: number }>(
    [paymentPath, walletPath, ledgerPath],
    (docs) => {
      const payment = docs[0],
        wallet = docs[1] ?? {},
        ledger = docs[2];
      const balance =
        typeof wallet["balanceMinor"] === "number" && Number.isSafeInteger(wallet["balanceMinor"])
          ? (wallet["balanceMinor"] as number)
          : 0;
      const walletCurrency =
        typeof wallet["currency"] === "string" ? (wallet["currency"] as string) : currency;
      if (walletCurrency !== currency)
        throw new ApiError(
          409,
          "WALLET_CURRENCY_MISMATCH",
          "This Amazon product does not match your wallet currency.",
        );
      if (payment || ledger) {
        if (payment?.["uid"] !== input.uid || payment?.["productId"] !== input.productId)
          throw new ApiError(
            409,
            "AMAZON_PURCHASE_ALREADY_CLAIMED",
            "This Amazon purchase has already been claimed.",
          );
        return { result: { credited: false, balanceMinor: balance }, writes: [] };
      }
      const next = balance + input.creditMinor;
      if (!Number.isSafeInteger(next))
        throw new ApiError(
          400,
          "WALLET_LIMIT_EXCEEDED",
          "The wallet balance exceeds the supported amount.",
        );
      const now = new Date().toISOString();
      return {
        result: { credited: true, balanceMinor: next },
        writes: [
          {
            update: {
              name: fs.docName(walletPath),
              fields: encodeFields({ balanceMinor: next, currency, updatedAt: now }),
            },
            updateMask: { fieldPaths: ["balanceMinor", "currency", "updatedAt"] },
          },
          {
            update: {
              name: fs.docName(paymentPath),
              fields: encodeFields({
                uid: input.uid,
                productId: input.productId,
                receiptHash: hash,
                provider: "amazon_appstore",
                status: "credited",
                creditMinor: input.creditMinor,
                currency,
                creditedAt: now,
              }),
            },
            currentDocument: { exists: false },
          },
          {
            update: {
              name: fs.docName(ledgerPath),
              fields: encodeFields({
                uid: input.uid,
                kind: "wallet_topup",
                description: "Amazon Appstore wallet top-up",
                amountMinor: input.creditMinor,
                productId: input.productId,
                currency,
                provider: "amazon_appstore",
                createdAt: now,
              }),
            },
            currentDocument: { exists: false },
          },
        ],
      };
    },
  );
}
