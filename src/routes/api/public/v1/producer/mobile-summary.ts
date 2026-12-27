import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requirePlatformRole } from "@/lib/server/roles";
import { currencyForCountry } from "@/lib/server/currency";
import { getPayoutRules, resolveMinimumPayout } from "@/lib/server/payouts/rules";

function amount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export const Route = createFileRoute("/api/public/v1/producer/mobile-summary")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const access = await requirePlatformRole(fs, user, "producer");
          const [producer, profile, channels] = await Promise.all([
            fs.getDoc("producers/" + user.uid),
            fs.getDoc("users/" + user.uid),
            fs.query("channels", {
              filters: [{ field: "ownerUid", op: "EQUAL", value: user.uid }],
              limit: 100,
            }),
          ]);
          const currency = currencyForCountry(profile?.["countryCode"]);
          const earningsByCurrency =
            producer?.["earningsBalanceByCurrency"] &&
            typeof producer["earningsBalanceByCurrency"] === "object"
              ? (producer["earningsBalanceByCurrency"] as Record<string, unknown>)
              : {};
          const earningsLifetimeByCurrency =
            producer?.["earningsLifetimeByCurrency"] &&
            typeof producer["earningsLifetimeByCurrency"] === "object"
              ? (producer["earningsLifetimeByCurrency"] as Record<string, unknown>)
              : {};
          const earningsBalanceMinor =
            typeof earningsByCurrency[currency] === "number"
              ? amount(earningsByCurrency[currency])
              : currency === "NGN"
                ? amount(producer?.["earningsBalanceMinor"])
                : 0;
          const payoutRules = await getPayoutRules(fs);
          const payoutMinimumMinor = await resolveMinimumPayout(fs, payoutRules, currency).catch(
            () => null,
          );
          return Response.json({
            // Smallest withdrawal, set in US dollars by Zillionaire and shown in the
            // producer's own account currency (null when today's rate is unavailable).
            payoutMinimum: {
              amountMinor: payoutMinimumMinor,
              currency,
              usdMinor: payoutRules.minimumPayoutUSDMinor,
            },
            // Verification state for the console: the Zillionaire owner's own studio is always
            // verified; everyone else shows their KYC review state ("APPROVED", "PENDING", ...).
            producerStatus: access.isZillionaireOwner
              ? "APPROVED"
              : typeof producer?.["verificationStatus"] === "string"
                ? String(producer["verificationStatus"]).toUpperCase()
                : "NOT_SUBMITTED",
            planStatus:
              typeof producer?.["planStatus"] === "string" ? producer["planStatus"] : "UNKNOWN",
            earningsBalanceMinor,
            earningsLifetimeMinor:
              typeof earningsLifetimeByCurrency[currency] === "number"
                ? amount(earningsLifetimeByCurrency[currency])
                : currency === "NGN"
                  ? amount(producer?.["earningsLifetimeMinor"])
                  : 0,
            earningsByCurrency,
            currency,
            channelCount: channels.length,
            publishedChannelCount: channels.filter((channel) => channel["published"] === true)
              .length,
            channels: channels.slice(0, 20).map((channel) => ({
              id: channel.__id,
              title: typeof channel["title"] === "string" ? channel["title"] : "Untitled channel",
              status:
                typeof channel["status"] === "string"
                  ? channel["status"]
                  : channel["published"] === true
                    ? "PUBLISHED"
                    : "DRAFT",
            })),
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
