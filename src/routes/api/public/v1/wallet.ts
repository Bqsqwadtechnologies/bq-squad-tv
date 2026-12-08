import { requireVerifiedViewer } from "@/lib/server/access";
import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getWallet } from "@/lib/server/api";
import { ensureAccountId } from "@/lib/server/account-id";
import { currencyForCountry, minorUnitDigits } from "@/lib/server/currency";
import { currencySymbol, formatMinorCurrency } from "@/lib/server/currency-format";
import {
  accountCountryFromProfile,
  alignWalletCurrency,
  parseResidency,
  resolveAccountCountry,
} from "@/lib/server/residency";

export const Route = createFileRoute("/api/public/v1/wallet")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { user } = await requireVerifiedViewer(request);
          const fs = await Firestore.create();
          const [initialWallet, profile] = await Promise.all([
            getWallet(fs, user.uid),
            fs.getDoc("users/" + user.uid),
          ]);
          let wallet = initialWallet;
          // Record today's IP sighting at most every few hours (feeds the 10-day country rule).
          const residency = parseResidency(profile?.["countryResidency"]);
          const lastSeen = residency.lastSeenAt ? Date.parse(residency.lastSeenAt) : NaN;
          let resolvedProfile = profile;
          if (
            !residency.confirmedCountry ||
            !Number.isFinite(lastSeen) ||
            Date.now() - lastSeen > 3 * 60 * 60_000
          ) {
            await resolveAccountCountry(fs, user.uid, request, profile).catch(() => null);
            resolvedProfile = await fs.getDoc("users/" + user.uid);
          }
          // Account country = owner test country, else the confirmed 10-day IP country.
          const countryCode = accountCountryFromProfile(resolvedProfile, request);
          if (countryCode && currencyForCountry(countryCode) !== wallet.currency) {
            const aligned = await alignWalletCurrency(
              fs,
              user.uid,
              currencyForCountry(countryCode),
            ).catch(() => null);
            if (aligned?.status === "converted") wallet = await getWallet(fs, user.uid);
          }
          const accountId = await ensureAccountId(fs, user.uid, resolvedProfile);
          return Response.json(
            {
              balanceMinor: wallet.balanceMinor,
              accountId,
              countryCode: countryCode ?? resolvedProfile?.["countryCode"] ?? null,
              countryCurrency: wallet.currency,
              currency: wallet.currency,
              currencySymbol: currencySymbol(wallet.currency),
              minorUnitDigits: minorUnitDigits(wallet.currency),
              formattedBalance: formatMinorCurrency(wallet.balanceMinor, wallet.currency),
              dailySpendLimitMinor: wallet.dailySpendLimitMinor,
              spentTodayMinor: wallet.spentTodayMinor,
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
