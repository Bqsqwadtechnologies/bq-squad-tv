import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { currencyForCountry, normalizeCountryCode } from "@/lib/server/currency";
import { resolvePlatformAccess } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { alignWalletCurrency, RESIDENCY_DAYS, resolveAccountCountry } from "@/lib/server/residency";

const countrySchema = z.object({
  // "AUTO" removes an owner test country and goes back to IP-based detection.
  countryCode: z.string().regex(/^([A-Za-z]{2}|AUTO|auto)$/),
});

export const Route = createFileRoute("/api/public/v1/profile/country")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          let profile = await fs.getDoc("users/" + user.uid);
          if (!profile) {
            const now = new Date().toISOString();
            profile = {
              email: user.email ?? "",
              role: "viewer",
              roles: ["viewer"],
              profileComplete: false,
              createdAt: now,
              updatedAt: now,
            };
            await fs.setDoc("users/" + user.uid, profile, { merge: true });
          }
          const [account, access] = await Promise.all([
            resolveAccountCountry(fs, user.uid, request, profile),
            resolvePlatformAccess(
              fs,
              user.uid,
              user.email,
              user.customClaims,
              user.emailVerified === true,
            ),
          ]);
          // The wallet follows the account country. A balance is converted at today's rate.
          const alignment = account.countryCode
            ? await alignWalletCurrency(fs, user.uid, account.currency).catch(() => null)
            : null;
          const wallet = await fs.getDoc("wallets/" + user.uid);
          const currency =
            typeof wallet?.["currency"] === "string" ? wallet["currency"] : account.currency;
          return Response.json(
            {
              countryCode: account.countryCode,
              currency,
              accountCurrency: account.currency,
              walletCurrencyLocked: currency !== account.currency,
              walletAlignment: alignment?.status ?? null,
              walletAlignmentReason:
                alignment && alignment.status === "deferred" ? alignment.reason : null,
              isZillionaireOwner: access.isZillionaireOwner,
              countrySource: account.source,
              detectedCountry: account.detectedCountry,
              pendingCountry: account.pendingCountry,
              pendingDaysRemaining: account.pendingDaysRemaining,
              residencyDays: RESIDENCY_DAYS,
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, countrySchema);
          const auto = body.countryCode.toUpperCase() === "AUTO";
          const nextCountry = auto ? null : normalizeCountryCode(body.countryCode);
          if (!auto && !nextCountry) {
            throw new ApiError(
              400,
              "COUNTRY_CODE_INVALID",
              "Choose a valid two-letter country code.",
            );
          }
          const fs = await Firestore.create();
          const access = await resolvePlatformAccess(
            fs,
            user.uid,
            user.email,
            user.customClaims,
            user.emailVerified === true,
          );
          if (!access.isZillionaireOwner) {
            throw new ApiError(
              403,
              "COUNTRY_AUTO_SELECTED",
              "Your country is selected automatically from your IP address.",
            );
          }
          const previous = await fs.getDoc("users/" + user.uid);
          await fs.setDoc(
            "users/" + user.uid,
            {
              countryTestOverride: nextCountry,
              ...(nextCountry
                ? {
                    countryCode: nextCountry,
                    preferredCurrency: currencyForCountry(nextCountry),
                    countryDetectionSource: "owner_test_override",
                  }
                : {}),
              countryUpdatedAt: new Date().toISOString(),
            },
            { merge: true },
          );
          const account = await resolveAccountCountry(fs, user.uid, request);
          const alignment = account.countryCode
            ? await alignWalletCurrency(fs, user.uid, account.currency).catch(() => null)
            : null;
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "owner.country.test_override",
            targetType: "user",
            targetId: user.uid,
            reason: auto
              ? "Zillionaire owner returned own account to automatic country"
              : "Zillionaire owner changed personal country for testing",
            metadata: {
              fromCountry: normalizeCountryCode(previous?.["countryCode"]),
              toCountry: account.countryCode,
              currency: account.currency,
            },
          });
          return Response.json(
            {
              countryCode: account.countryCode,
              currency: account.currency,
              walletAlignment: alignment?.status ?? null,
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
