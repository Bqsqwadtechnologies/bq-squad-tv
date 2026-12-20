import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { AD_UPLOADS, signedAdMediaUrl } from "@/lib/server/ad-creative-storage";

const SIGNED_TTL_SECONDS = 3600;
const CACHE_MS = 45 * 60_000;
const cache = new Map<string, { url: string; expiresAt: number }>();

/**
 * Streams an approved-for-upload ad file from whichever ads bucket holds it. Ads are shown to
 * signed-out visitors too, so this needs no sign-in; it only serves files that passed the
 * upload checks. It redirects to a short-lived signed link, which supports range requests, so
 * video ads seek and stream on web and Android.
 */
export const Route = createFileRoute("/api/public/v1/advertise/media/$uploadId")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        try {
          if (!/^up_[a-f0-9]{20}$/.test(params.uploadId)) {
            throw new ApiError(404, "AD_MEDIA_NOT_FOUND", "That file wasn't found.");
          }
          const now = Date.now();
          let entry = cache.get(params.uploadId);
          if (!entry || entry.expiresAt <= now) {
            const fs = await Firestore.create();
            const doc = await fs.getDoc(`${AD_UPLOADS}/${params.uploadId}`);
            if (!doc || doc["status"] !== "READY" || doc["storageProvider"] !== "lovable_storage") {
              throw new ApiError(404, "AD_MEDIA_NOT_FOUND", "That file wasn't found.");
            }
            const url = await signedAdMediaUrl(
              String(doc["bucket"]),
              String(doc["objectName"]),
              SIGNED_TTL_SECONDS,
            );
            entry = { url, expiresAt: now + CACHE_MS };
            if (cache.size > 2000) cache.clear();
            cache.set(params.uploadId, entry);
          }
          return new Response(null, {
            status: 302,
            headers: {
              location: entry.url,
              "cache-control": "public, max-age=600",
              "x-content-type-options": "nosniff",
            },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
