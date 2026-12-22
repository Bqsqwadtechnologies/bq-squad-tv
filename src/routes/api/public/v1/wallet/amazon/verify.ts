import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getWallet, parseBody, requireUser } from "@/lib/server/api";
import { getPricingConfig } from "@/lib/server/pricing";
import { getGooglePlayProducts } from "@/lib/server/google-play";
import { creditAmazonPurchase, verifyAmazonReceipt } from "@/lib/server/amazon-appstore";
import { rewardReferralSafely } from "@/lib/server/referrals";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { assertRiskStepUp, recordRiskSignal } from "@/lib/server/risk-engine";

const schema = z.object({
  productId: z.string().regex(/^[A-Za-z0-9._-]{1,150}$/),
  receiptId: z.string().min(10).max(2048),
  amazonUserId: z.string().min(1).max(512),
});

/** Amazon Appstore version of the app (Fire TV, Fire tablets): check a receipt, then credit the wallet once. */
export const Route = createFileRoute("/api/public/v1/wallet/amazon/verify")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          if (!user.emailVerified)
            throw new ApiError(
              403,
              "EMAIL_VERIFICATION_REQUIRED",
              "Verify your email before purchasing wallet credits.",
            );
          const body = await parseBody(request, schema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "amazon-verify:" + user.uid, { limit: 10, windowMs: 60_000 });
          await assertRiskStepUp(fs, user.uid, user.authTime);
          const wallet = await getWallet(fs, user.uid);
          const currency = wallet.currency;
          const config = await getPricingConfig(fs);
          const product = getGooglePlayProducts(config, currency).find(
            (item) => item.productId === body.productId,
          );
          if (!product)
            throw new ApiError(
              400,
              "AMAZON_PRODUCT_UNAVAILABLE",
              "This top-up pack is not configured.",
            );
          try {
            await verifyAmazonReceipt(body);
          } catch (error) {
            await recordRiskSignal(fs, user.uid, "failed_payment");
            throw error;
          }
          const result = await creditAmazonPurchase(fs, {
            uid: user.uid,
            productId: body.productId,
            receiptId: body.receiptId,
            creditMinor: product.creditMinor,
            currency,
          });
          if (result.credited) {
            await rewardReferralSafely(fs, {
              uid: user.uid,
              creditMinor: product.creditMinor,
              walletCurrency: currency,
              reference: "amazon_" + body.receiptId.slice(0, 40),
            });
          }
          return Response.json({
            ...result,
            processed: true,
            currency,
            message: result.credited ? "Wallet credited." : "This purchase was already processed.",
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
