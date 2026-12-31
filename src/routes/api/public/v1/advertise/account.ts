import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { upsertAdAccount } from "@/lib/server/ads-account";
import { AD_LEDGER } from "@/lib/server/self-serve-ads";
import { businessSchema } from "./-campaign-input";
import { advertiserContext } from "./-context";
import { z } from "zod";

/** The advertiser's ads account: balance, verification state, business details and money history. */
export const Route = createFileRoute("/api/public/v1/advertise/account")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const [context, ledger] = await Promise.all([
            advertiserContext(fs, user.uid, request),
            fs
              .query(AD_LEDGER, {
                filters: [{ field: "uid", op: "EQUAL", value: user.uid }],
                limit: 200,
              })
              .catch(() => []),
          ]);
          return Response.json({
            account: context.account,
            currency: context.currency,
            country: context.country || null,
            minDepositMinor: context.minDepositMinor,
            ledger: ledger
              .map((row) => ({
                id: row.__id,
                kind: row["kind"],
                description: row["description"],
                amountMinor: row["amountMinor"],
                currency: row["currency"],
                campaignId: row["campaignId"] ?? null,
                createdAt: row["createdAt"] ?? null,
              }))
              .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))),
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      /** Saves business details. Details of a verified account are locked. */
      PUT: async ({ request }) => {
        try {
          const user = await requireUser(request);
          if (!user.emailVerified) {
            throw new ApiError(
              403,
              "EMAIL_NOT_VERIFIED",
              "Verify your email before opening an ads account.",
            );
          }
          const body = await parseBody(request, z.object({ business: businessSchema }));
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "advertise-account:" + user.uid, {
            limit: 10,
            windowMs: 3_600_000,
          });
          const context = await advertiserContext(fs, user.uid, request);
          await upsertAdAccount(fs, {
            uid: user.uid,
            email: user.email ?? null,
            country: context.country,
            currency: context.currency,
            business: body.business,
            kind: context.account?.kind === "producer" ? "producer" : "advertiser",
          });
          const fresh = await advertiserContext(fs, user.uid, request);
          return Response.json({ account: fresh.account });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
