import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import {
  ADVERTISER_CATEGORIES,
  cpmFor,
  perViewMicro,
  priceForCountry,
  ratesFor,
} from "@/lib/server/self-serve-ads";
import { advertiserContext } from "./-context";

/** Prices for 1,000 views in each open country, already converted to the advertiser's own currency. */
export const Route = createFileRoute("/api/public/v1/advertise/prices")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const context = await advertiserContext(fs, user.uid, request);
          const { prices, currency } = context;
          const needed = new Set<string>([currency, prices.defaultPrice.currency]);
          for (const price of Object.values(prices.countries)) needed.add(price.currency);
          let rates: Record<string, number> = {};
          let converted = true;
          try {
            rates = await ratesFor(fs, [...needed]);
          } catch {
            converted = false;
          }
          const local = (price: ReturnType<typeof priceForCountry>, format: "banner" | "video") => {
            try {
              return Math.ceil(
                (perViewMicro(cpmFor(price, format), price.currency, currency, rates) * 1000) /
                  1_000_000,
              );
            } catch {
              return null;
            }
          };
          const countries: Record<
            string,
            {
              enabled: boolean;
              bannerPer1000Minor: number | null;
              videoPer1000Minor: number | null;
            }
          > = {};
          for (const [code, price] of Object.entries(prices.countries)) {
            countries[code] = {
              enabled: price.enabled,
              bannerPer1000Minor: local(price, "banner"),
              videoPer1000Minor: local(price, "video"),
            };
          }
          return Response.json({
            currency,
            converted,
            yourCountry: context.country || null,
            countries,
            otherCountries: {
              enabled: prices.defaultPrice.enabled,
              bannerPer1000Minor: local(prices.defaultPrice, "banner"),
              videoPer1000Minor: local(prices.defaultPrice, "video"),
            },
            minViews: prices.minViews,
            maxDurationDays: prices.maxDurationDays,
            minDepositMinor: context.minDepositMinor,
            repeatViewCooldownSeconds: prices.repeatViewCooldownSeconds,
            maxChargedViewsPerViewerPerDay: prices.maxChargedViewsPerViewerPerDay,
            categories: ADVERTISER_CATEGORIES,
            account: context.account,
            // Older screens read these.
            prices: { minViews: prices.minViews },
            wallet: { balanceMinor: context.account?.balanceMinor ?? 0, currency },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
