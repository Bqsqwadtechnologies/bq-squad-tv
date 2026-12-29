import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { cachedValue, cachingFirestore } from "@/lib/server/catalog-cache";
import { accountCountryFromProfile } from "@/lib/server/residency";
import { getTrendingConfig } from "@/lib/server/trending";
import { getDiscoverySettings } from "@/lib/server/discovery";
import {
  AUTH_BACKDROP_SETTINGS_DOC,
  loadAuthBackdrop,
  normalizeAuthBackdropSettings,
} from "@/lib/server/auth-backdrop";

/**
 * Public, signed-out poster wall for the sign-in and sign-up screens.
 * Family-safe titles only; returns posters, titles and star ratings, nothing else.
 */
export const Route = createFileRoute("/api/public/v1/catalog/auth-backdrop")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        try {
          const country = (accountCountryFromProfile(null, request) ?? "").toUpperCase();
          const items = await cachedValue(
            "auth-backdrop:" + (country || "XX"),
            async () => {
              const fs = cachingFirestore(await Firestore.create());
              const [rawSettings, trendingConfig, discovery] = await Promise.all([
                fs.getDoc(AUTH_BACKDROP_SETTINGS_DOC).catch(() => null),
                getTrendingConfig(fs),
                getDiscoverySettings(fs),
              ]);
              return loadAuthBackdrop(fs, {
                country,
                settings: normalizeAuthBackdropSettings(rawSettings),
                trendingConfig,
                minRatings: discovery.topRatedMinRatings,
              });
            },
            10 * 60_000,
          );
          return Response.json(
            { items },
            { headers: { "Cache-Control": "public, max-age=300, stale-while-revalidate=600" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
