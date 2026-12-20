import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { budgetHoldMinor, lockCampaignPrices } from "@/lib/server/self-serve-ads";
import { quoteSchema } from "./-campaign-input";
import { advertiserContext } from "./-context";

export const Route = createFileRoute("/api/public/v1/advertise/quote")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, quoteSchema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "advertise-quote:" + user.uid, {
            limit: 60,
            windowMs: 60_000,
          });
          const context = await advertiserContext(fs, user.uid, request);
          const countries = [...new Set(body.targetCountries)];
          const locked = await lockCampaignPrices(
            fs,
            context.prices,
            body.format,
            countries,
            context.currency,
          );
          const holdMinor = budgetHoldMinor(locked, body.viewsTarget);
          const balanceMinor = context.account?.balanceMinor ?? 0;
          return Response.json({
            currency: context.currency,
            balanceMinor,
            perCountryMicro: locked.perCountryMicro,
            defaultMicro: locked.defaultMicro,
            holdMinor,
            enoughBalance: balanceMinor >= holdMinor,
            shortMinor: Math.max(0, holdMinor - balanceMinor),
            minViews: context.prices.minViews,
            minDepositMinor: context.minDepositMinor,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
