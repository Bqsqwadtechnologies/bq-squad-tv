import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getWallet, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  AD_PRICES_DOC,
  budgetHoldMinor,
  lockCampaignPrices,
  readPriceConfig,
} from "@/lib/server/self-serve-ads";
import { quoteSchema } from "./-campaign-input";

export const Route = createFileRoute("/api/public/v1/advertise/quote")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, quoteSchema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "advertise-quote:" + user.uid, { limit: 60, windowMs: 60_000 });
          const prices = readPriceConfig(await fs.getDoc(AD_PRICES_DOC));
          const wallet = await getWallet(fs, user.uid);
          const countries = [...new Set(body.targetCountries)];
          const locked = await lockCampaignPrices(fs, prices, body.format, countries, wallet.currency);
          const holdMinor = budgetHoldMinor(locked, body.viewsTarget);
          return Response.json({
            currency: wallet.currency,
            balanceMinor: wallet.balanceMinor,
            perCountryMicro: locked.perCountryMicro,
            defaultMicro: locked.defaultMicro,
            holdMinor,
            enoughBalance: wallet.balanceMinor >= holdMinor,
            minViews: prices.minViews,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
