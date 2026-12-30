import { cachedConfigDoc } from "@/lib/server/config-cache";
import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { backendFailureCause } from "@/lib/server/api";
import { getPlatformFlags, publicFlags } from "@/lib/server/flags";
import { currencyForCountry } from "@/lib/server/currency";
import { headerCountryFromRequest } from "@/lib/server/country-detection";
import { getPlatformSettings } from "@/lib/server/platform-settings";
import { optionalViewer } from "@/lib/server/catalog-cache";
import { viewerCountryFor } from "@/lib/server/residency";
import { requireUser } from "@/lib/server/api";
import { viewerCurrencyFor } from "@/lib/server/viewer-display-price";

function countryFromRequest(request: Request): string | null {
  // Network location only. Browser language (en-US etc.) says nothing about where someone is
  // and previously made Nigerian viewers see dollar signs.
  const fromHost = headerCountryFromRequest(request);
  if (fromHost) return fromHost;
  const explicit = request.headers.get("x-country-code")?.trim().toUpperCase();
  return explicit && /^[A-Z]{2}$/.test(explicit) ? explicit : null;
}

function currencySymbol(currency: string): string {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
        .formatToParts(0)
        .find((part) => part.type === "currency")?.value ?? currency
    );
  } catch {
    return currency;
  }
}

export const Route = createFileRoute("/api/public/v1/config/client")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const fs = await Firestore.create();
          const [flags, legal, settings] = await Promise.all([
            getPlatformFlags(fs),
            cachedConfigDoc(fs, "config/legalPageVersions"),
            getPlatformSettings(fs),
          ]);

          // Signed-in users get their account country (including a country the Zillionaire set
          // for them), so prices and currency match as if they really are in that country.
          const user = await optionalViewer(request, requireUser);
          const accountCountry = user ? await viewerCountryFor(fs, user.uid, request) : "";
          const detectedCountry = accountCountry || countryFromRequest(request);
          // Signed-in viewers see the currency their wallet is charged in.
          const currency = user
            ? await viewerCurrencyFor(fs, user.uid, detectedCountry)
            : currencyForCountry(detectedCountry);

          const rawVersions = legal?.["versions"];
          const legalPageVersions =
            rawVersions && typeof rawVersions === "object" && !Array.isArray(rawVersions)
              ? Object.fromEntries(
                  Object.entries(rawVersions as Record<string, unknown>).filter(
                    ([key, value]) =>
                      ["privacy", "terms", "producerTerms", "contentPolicy"].includes(key) &&
                      typeof value === "string" &&
                      value.length <= 80,
                  ),
                )
              : {
                  terms: settings.termsVersion,
                  privacy: settings.privacyVersion,
                  producerTerms: settings.producerTermsVersion,
                };

          const pFlags = publicFlags(flags);
          if (settings.maintenanceMode) {
            pFlags.maintenanceMode = true;
          }

          return Response.json(
            {
              flags: pFlags,
              legalPageVersions,
              currency,
              currencySymbol: currencySymbol(currency),
              maintenance: {
                active: settings.maintenanceMode,
                message: settings.maintenanceMessage,
                endsAt: settings.maintenanceEndsAt,
              },
              announcement: settings.announcementEnabled
                ? {
                    enabled: true,
                    text: settings.announcementText,
                    type: settings.announcementType,
                    link: settings.announcementLink,
                    linkLabel: settings.announcementLinkLabel,
                    dismissible: settings.announcementDismissible,
                  }
                : {
                    enabled: false,
                    text: "",
                    type: "info",
                    link: "",
                    linkLabel: "",
                    dismissible: true,
                  },
              appVersion: {
                minAndroidVersionCode: settings.minAndroidVersionCode,
                latestAndroidVersionCode: settings.latestAndroidVersionCode,
                versionName: settings.androidVersionName,
                forceUpdateAndroid: settings.forceUpdateAndroid,
                androidUpdateUrl: settings.androidUpdateUrl,
              },
              commerce: {
                defaultCurrency: settings.defaultCurrency,
                supportedCurrencies: settings.supportedCurrencies,
                defaultRatePerMinuteMinor: settings.defaultRatePerMinuteMinor,
                minimumSessionBalanceMinor: settings.minimumSessionBalanceMinor,
              },
            },
            {
              headers: {
                "cache-control": "private, max-age=60",
                vary: "cf-ipcountry, authorization",
              },
            },
          );
        } catch (error) {
          // Settings could not be read (usually the database is unreachable): say why, safely.
          const cause = error instanceof ApiError ? backendFailureCause(error) : "other";
          console.error("Client config fallback", error);
          return Response.json(
            {
              ...(cause ? { degraded: { cause } } : {}),
              // A database problem is not maintenance: keep the site open. Each action is
              // still checked by the server, which refuses what it cannot verify.
              flags: {
                waitingRoom: false,
                maintenanceMode: false,
                signupsOpen: true,
                commentsOpen: true,
                newStreamGrants: false,
                adultChannels: false,
              },
              legalPageVersions: {},
              currency: "USD",
              currencySymbol: "$",
              maintenance: {
                active: false,
                message: "",
                endsAt: null,
              },
              announcement: {
                enabled: false,
                text: "",
                type: "info",
                link: "",
                linkLabel: "",
                dismissible: true,
              },
              appVersion: {
                minAndroidVersionCode: 1,
                latestAndroidVersionCode: 1,
                versionName: "1.0.0",
                forceUpdateAndroid: false,
                androidUpdateUrl: "",
              },
              commerce: {
                defaultCurrency: "USD",
                supportedCurrencies: ["USD"],
                defaultRatePerMinuteMinor: 500,
                minimumSessionBalanceMinor: 2500,
              },
            },
            {
              headers: {
                "cache-control": "private, max-age=60",
                vary: "cf-ipcountry, authorization",
              },
            },
          );
        }
      },
    },
  },
});
