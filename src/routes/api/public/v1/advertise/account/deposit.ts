import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { evaluatePaymentFraud } from "@/lib/server/abuse-protection";
import { assertRiskStepUp, recordRiskSignal } from "@/lib/server/risk-engine";
import { depositChargeCurrencies } from "@/lib/server/ads-account";
import { minorUnitDigits } from "@/lib/server/currency";
import { convertMinor, ratesFor } from "@/lib/server/self-serve-ads";
import { advertiserContext } from "../-context";

const schema = z.object({
  /** Amount to add to the ads account, in minor units of the account currency. */
  amountMinor: z.number().int().positive().max(1_000_000_000_000),
  /** Page Paystack returns to; only BQ SQWAD's own ads pages are allowed. */
  returnPath: z.enum(["/advertise", "/producer/promote"]).default("/advertise"),
});

/** Starts a Paystack checkout that, once confirmed, adds money to the ads account. */
export const Route = createFileRoute("/api/public/v1/advertise/account/deposit")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          if (!user.emailVerified) {
            throw new ApiError(
              403,
              "EMAIL_VERIFICATION_REQUIRED",
              "Verify your email before depositing.",
            );
          }
          if (!user.email)
            throw new ApiError(400, "EMAIL_REQUIRED", "Add an email address before depositing.");
          const { amountMinor, returnPath } = await parseBody(request, schema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "ads-deposit:" + user.uid, { limit: 5, windowMs: 60_000 });
          await assertRiskStepUp(fs, user.uid, user.authTime);
          const context = await advertiserContext(fs, user.uid, request);
          if (!context.account) {
            throw new ApiError(
              409,
              "AD_ACCOUNT_MISSING",
              "Create your first ad to open your ads account, then deposit.",
            );
          }
          if (context.account.status === "SUSPENDED") {
            throw new ApiError(
              403,
              "AD_ACCOUNT_BLOCKED",
              "Your ads account is suspended. Contact BQ SQWAD support.",
            );
          }
          const accountCurrency = context.account.currency;
          if (context.minDepositMinor === null) {
            throw new ApiError(
              503,
              "AD_FX_UNAVAILABLE",
              "Deposits are paused while exchange rates update. Try again shortly.",
            );
          }
          if (amountMinor < context.minDepositMinor) {
            const major = context.minDepositMinor / 10 ** minorUnitDigits(accountCurrency);
            throw new ApiError(
              400,
              "AD_DEPOSIT_TOO_LOW",
              `The smallest deposit is ${accountCurrency} ${major.toLocaleString()}.`,
            );
          }
          const secret = process.env["PAYSTACK_SECRET_KEY"];
          if (!secret)
            throw new ApiError(
              503,
              "PAYSTACK_NOT_CONFIGURED",
              "Website payments are not configured.",
            );
          const clientIp =
            request.headers.get("cf-connecting-ip") ||
            request.headers.get("x-real-ip") ||
            request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
            "127.0.0.1";
          const chargeCurrencies = depositChargeCurrencies(accountCurrency);
          const rates = await ratesFor(fs, [accountCurrency, ...chargeCurrencies, "USD"]);
          let fraudChecked = false;
          for (let index = 0; index < chargeCurrencies.length; index++) {
            const currency = chargeCurrencies[index]!;
            const chargeMinor = Math.ceil(
              convertMinor(amountMinor, accountCurrency, currency, rates),
            );
            if (!fraudChecked) {
              const fraud = await evaluatePaymentFraud(fs, {
                uid: user.uid,
                amountMinor: chargeMinor,
                currency,
                clientIp,
              });
              if (!fraud.allowed) {
                throw new ApiError(
                  403,
                  "PAYMENT_SECURITY_HOLD",
                  "Payment held for security review. Please contact support.",
                );
              }
              fraudChecked = true;
              await recordRiskSignal(fs, user.uid, "topup");
            }
            const reference = "BQAD_" + crypto.randomUUID().replace(/-/g, "");
            const path = "payments/paystack_" + reference;
            await fs.setDoc(
              path,
              {
                uid: user.uid,
                email: user.email,
                reference,
                paymentType: "ads_deposit",
                amountMinor: chargeMinor,
                creditMinor: amountMinor,
                currency,
                accountCurrency,
                provider: "paystack",
                status: "initializing",
                createdAt: new Date().toISOString(),
              },
              { mustNotExist: true },
            );
            const callback = new URL(returnPath, request.url);
            callback.searchParams.set("deposit", reference);
            const response = await fetch("https://api.paystack.co/transaction/initialize", {
              method: "POST",
              headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
              body: JSON.stringify({
                email: user.email,
                amount: chargeMinor,
                currency,
                reference,
                callback_url: callback.toString(),
                metadata: {
                  uid: user.uid,
                  paymentType: "ads_deposit",
                  creditMinor: amountMinor,
                  accountCurrency,
                  platform: "website",
                },
              }),
            });
            const result = (await response.json().catch(() => ({}))) as {
              status?: boolean;
              message?: string;
              data?: { authorization_url?: string };
            };
            if (response.ok && result.status === true && result.data?.authorization_url) {
              await fs.patchDoc(path, { status: "pending", updatedAt: new Date().toISOString() });
              return Response.json(
                {
                  authorizationUrl: result.data.authorization_url,
                  reference,
                  amountMinor: chargeMinor,
                  currency,
                  creditMinor: amountMinor,
                  accountCurrency,
                },
                { status: 201 },
              );
            }
            await fs.patchDoc(path, {
              status: "initialize_failed",
              updatedAt: new Date().toISOString(),
            });
            const message = typeof result.message === "string" ? result.message : "";
            const refused =
              /currency.*(not supported|unsupported|not enabled|not allowed)|unsupported.*currency/i.test(
                message,
              );
            if (refused && index < chargeCurrencies.length - 1) continue;
            break;
          }
          throw new ApiError(
            502,
            "PAYSTACK_INITIALIZE_FAILED",
            "Paystack could not start checkout. Please try again in a moment.",
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
