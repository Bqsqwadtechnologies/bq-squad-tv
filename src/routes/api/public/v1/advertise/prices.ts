import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getWallet, requireUser } from "@/lib/server/api";
import { viewerCountryFor } from "@/lib/server/residency";
import {
  AD_PRICES_DOC,
  ADVERTISER_CATEGORIES,
  readPriceConfig,
} from "@/lib/server/self-serve-ads";

export const Route = createFileRoute("/api/public/v1/advertise/prices")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const [raw, wallet, country] = await Promise.all([
            fs.getDoc(AD_PRICES_DOC),
            getWallet(fs, user.uid),
            viewerCountryFor(fs, user.uid, request),
          ]);
          const prices = readPriceConfig(raw);
          return Response.json({
            prices: {
              defaultPrice: prices.defaultPrice,
              countries: prices.countries,
              minViews: prices.minViews,
              repeatViewCooldownSeconds: prices.repeatViewCooldownSeconds,
              maxChargedViewsPerViewerPerDay: prices.maxChargedViewsPerViewerPerDay,
            },
            categories: ADVERTISER_CATEGORIES,
            wallet: { balanceMinor: wallet.balanceMinor, currency: wallet.currency },
            yourCountry: country || null,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
