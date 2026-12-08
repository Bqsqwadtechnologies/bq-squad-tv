import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { resolvePlatformAccess } from "@/lib/server/roles";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  hasValidImageSignature,
  MAX_POSTER_BYTES,
  POSTER_BUCKET,
  POSTER_EXTENSIONS,
  posterStoragePath,
} from "@/lib/server/poster-image";

/**
 * Saves a featured photo / poster for a title being uploaded and returns a permanent
 * public URL for it. Producers and Zillionaire operators can upload posters.
 */
export const Route = createFileRoute("/api/public/v1/uploads/poster")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const access = await resolvePlatformAccess(
            fs,
            user.uid,
            user.email,
            user.customClaims,
            user.emailVerified === true,
          );
          const allowed =
            access.isZillionaireOwner ||
            access.roles.includes("producer") ||
            access.zillionaireModules.length > 0;
          if (!allowed) {
            throw new ApiError(
              403,
              "POSTER_UPLOAD_FORBIDDEN",
              "Only producers and the Zillionaire team can add title photos.",
            );
          }
          await enforceRateLimit(fs, "title-poster:" + user.uid, {
            limit: 40,
            windowMs: 60 * 60_000,
          });
          const form = await request.formData();
          const file = form.get("file");
          if (
            !file ||
            typeof file === "string" ||
            typeof (file as Blob).arrayBuffer !== "function"
          ) {
            throw new ApiError(400, "POSTER_FILE_REQUIRED", "Choose a photo to use as the poster.");
          }
          if (file.size < 1 || file.size > MAX_POSTER_BYTES) {
            throw new ApiError(
              413,
              "POSTER_TOO_LARGE",
              "The poster photo must be 8 MB or smaller.",
            );
          }
          const mimeType = file.type.toLowerCase();
          const extension = POSTER_EXTENSIONS[mimeType];
          if (!extension) {
            throw new ApiError(415, "POSTER_TYPE_INVALID", "Use a JPEG, PNG or WebP photo.");
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (!hasValidImageSignature(bytes, mimeType)) {
            throw new ApiError(
              400,
              "POSTER_SIGNATURE_INVALID",
              "That file doesn't look like a real photo. Please choose another image.",
            );
          }
          const safeUid = user.uid.replace(/[^A-Za-z0-9]/g, "").slice(0, 128) || "user";
          const posterId = safeUid + "_" + crypto.randomUUID().replace(/-/g, "") + "." + extension;
          const path = posterStoragePath(posterId);
          if (!path)
            throw new ApiError(400, "POSTER_PATH_INVALID", "The poster could not be saved.");
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { error } = await supabaseAdmin.storage
            .from(POSTER_BUCKET)
            .upload(path, Buffer.from(bytes), {
              contentType: mimeType,
              upsert: false,
              cacheControl: "31536000",
            });
          if (error) {
            throw new ApiError(
              503,
              "POSTER_STORAGE_FAILED",
              "We couldn't save the poster just now. Please try again in a moment.",
            );
          }
          const origin = new URL(request.url).origin;
          return Response.json({
            success: true,
            posterId,
            posterUrl: origin + "/api/public/v1/posters/" + posterId,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
