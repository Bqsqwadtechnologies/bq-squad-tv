import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { AD_PRICES_DOC, readPriceConfig } from "@/lib/server/self-serve-ads";

const price = z.object({
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/),
  bannerCpmMinor: z.number().int().min(0).max(1_000_000_000),
  videoCpmMinor: z.number().int().min(0).max(1_000_000_000),
  enabled: z.boolean().default(true),
});
const schema = z.object({
  defaultPrice: price,
  countries: z.record(z.string().regex(/^[A-Z]{2}$/), price),
  minViews: z.number().int().min(100).max(100_000_000),
  repeatViewCooldownSeconds: z
    .number()
    .int()
    .min(0)
    .max(7 * 86_400),
  maxChargedViewsPerViewerPerDay: z.number().int().min(1).max(100),
  minDepositUsdCents: z.number().int().min(1).max(10_000_000).default(100),
  maxDurationDays: z.number().int().min(1).max(365).default(90),
});

/** Per-country price for 1,000 views (CPM), set by the Zillionaire. */
export const Route = createFileRoute("/api/public/v1/zillionaire/ads/country-prices")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "ads");
          return Response.json({ prices: readPriceConfig(await fs.getDoc(AD_PRICES_DOC)) });
        } catch (error) {
          return errorBody(error);
        }
      },
      PUT: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "ads");
          const body = await parseBody(request, schema);
          const before = await fs.getDoc(AD_PRICES_DOC);
          const next = { ...body, updatedAt: new Date().toISOString(), updatedBy: user.uid };
          await fs.setDoc(AD_PRICES_DOC, next);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            actorEmail: user.email,
            action: "ads.country_prices.update",
            targetType: "config",
            targetId: "adCountryPrices",
            reason: "Updated advertiser prices per country",
            before,
            after: next,
          });
          return Response.json({ prices: readPriceConfig(next) });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
