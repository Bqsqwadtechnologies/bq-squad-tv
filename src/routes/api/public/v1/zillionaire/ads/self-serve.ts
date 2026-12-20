import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { MICRO, publicCampaignView } from "@/lib/server/self-serve-ads";

/** Every BQ SQWAD Ads (self-serve) campaign with live totals, for the Zillionaire console. */
export const Route = createFileRoute("/api/public/v1/zillionaire/ads/self-serve")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "ads");
          const rows = await fs.query("adCampaigns", {
            filters: [{ field: "selfServe", op: "EQUAL", value: true }],
            limit: 1000,
          });
          const campaigns = rows
            .map(publicCampaignView)
            .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
          const byCurrency: Record<string, { heldMinor: number; spentMinor: number; refundedMinor: number }> = {};
          const viewsByCountry: Record<string, number> = {};
          let views = 0;
          let impressions = 0;
          let clicks = 0;
          for (const row of rows) {
            const currency = String(row["currency"] ?? "NGN");
            const bucket = (byCurrency[currency] ??= { heldMinor: 0, spentMinor: 0, refundedMinor: 0 });
            bucket.heldMinor += Number(row["budgetHeldMinor"] ?? 0);
            bucket.spentMinor += Math.ceil(Number(row["spentMicro"] ?? 0) / MICRO);
            bucket.refundedMinor += Number(row["refundedMinor"] ?? 0);
            views += Number(row["chargedViews"] ?? 0);
            impressions += Number(row["impressions"] ?? 0);
            clicks += Number(row["clicks"] ?? 0);
            for (const [code, count] of Object.entries((row["viewsByCountry"] as Record<string, number>) ?? {})) {
              viewsByCountry[code] = (viewsByCountry[code] ?? 0) + Number(count);
            }
          }
          const counts: Record<string, number> = {};
          for (const c of campaigns) counts[c.status] = (counts[c.status] ?? 0) + 1;
          return Response.json({
            campaigns,
            totals: { views, impressions, clicks, byCurrency, viewsByCountry, counts },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
