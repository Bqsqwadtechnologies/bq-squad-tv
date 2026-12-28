import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { isSafeStoragePath } from "@/lib/server/storage/security";
import { isRemovedTitle } from "@/lib/server/storage/remove-title";
import { writeAuditLog } from "@/lib/server/audit";
import {
  hasTrailer,
  requireTrailerEditor,
  signedTrailerUrl,
  trailerPath,
  TRAILER_BUCKET,
  TRAILER_MAX_BYTES,
  TRAILER_TYPES,
} from "@/lib/server/trailers";

const ID = /^[A-Za-z0-9_-]{1,128}$/;

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start"),
    filename: z.string().trim().min(1).max(200),
    sizeBytes: z.number().int().positive().max(TRAILER_MAX_BYTES),
    contentType: z.string().trim().max(100).optional(),
  }),
  z.object({ action: z.literal("finish"), uploadId: z.string().regex(/^[a-f0-9]{32}$/) }),
  z.object({ action: z.literal("remove") }),
]);

const inferredType: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

/** A trailer can be watched once the title is approved; its producer and admins can always see it. */
function isWatchable(asset: Record<string, unknown>): boolean {
  if (isRemovedTitle(asset) || asset["removedAt"]) return false;
  const status = String(asset["status"] ?? "");
  return status === "ready" || status === "published" || status === "ACTIVE";
}

/**
 * Free trailer for a title.
 * GET  — anyone: sends the viewer to a short-lived link to the trailer (never charged).
 * POST — the title's producer or a Zillionaire: upload, replace or remove the trailer.
 */
export const Route = createFileRoute("/api/public/v1/titles/$titleId/trailer")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          if (!ID.test(params.titleId)) {
            throw new ApiError(400, "TITLE_ID_INVALID", "The title is invalid.");
          }
          const fs = await Firestore.create();
          const asset = await fs.getDoc("contentAssets/" + params.titleId);
          if (!asset || !hasTrailer(asset)) {
            throw new ApiError(404, "TRAILER_NOT_FOUND", "This title has no trailer yet.");
          }
          if (!isWatchable(asset)) {
            // The producer and admins can check a trailer before the title is approved.
            const user = await requireUser(request).catch(() => null);
            if (!user)
              throw new ApiError(404, "TRAILER_NOT_FOUND", "This trailer is not available.");
            await requireTrailerEditor(fs, user, asset);
          }
          const url = await signedTrailerUrl(asset, 3600);
          if (!url) throw new ApiError(404, "TRAILER_NOT_FOUND", "This trailer is not available.");
          if (new URL(request.url).searchParams.get("format") === "json") {
            return Response.json({ url }, { headers: { "cache-control": "private, max-age=600" } });
          }
          return new Response(null, {
            status: 302,
            headers: { location: url, "cache-control": "private, max-age=600" },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request, params }) => {
        try {
          if (!ID.test(params.titleId)) {
            throw new ApiError(400, "TITLE_ID_INVALID", "The title is invalid.");
          }
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const assetPath = "contentAssets/" + params.titleId;
          const asset = await fs.getDoc(assetPath);
          if (!asset || isRemovedTitle(asset)) {
            throw new ApiError(404, "TITLE_NOT_FOUND", "This title was not found.");
          }
          const role = await requireTrailerEditor(fs, user, asset);
          const body = await parseBody(request, actionSchema);
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

          if (body.action === "start") {
            await enforceRateLimit(fs, "trailer-upload:" + user.uid, {
              limit: 20,
              windowMs: 60 * 60_000,
            });
            const leaf = (body.filename.split(/[\\/]/).pop() ?? "")
              .normalize("NFKC")
              .replace(/[^A-Za-z0-9._-]/g, "_")
              .slice(0, 120);
            const extension = leaf.toLowerCase().split(".").pop() || "";
            const contentType = (body.contentType || inferredType[extension] || "").toLowerCase();
            if (!leaf || leaf === "." || leaf === ".." || !TRAILER_TYPES.includes(contentType)) {
              throw new ApiError(
                415,
                "TRAILER_TYPE_NOT_ALLOWED",
                "Upload the trailer as an MP4, WebM or MOV video.",
              );
            }
            const uploadId = crypto.randomUUID().replace(/-/g, "");
            const storagePath = `trailers/${params.titleId}/${uploadId}/${leaf}`;
            if (!isSafeStoragePath(storagePath)) {
              throw new ApiError(400, "STORAGE_PATH_INVALID", "The file name is invalid.");
            }
            const { data, error } = await supabaseAdmin.storage
              .from(TRAILER_BUCKET)
              .createSignedUploadUrl(storagePath, { upsert: false });
            if (error || !data?.signedUrl) {
              throw new ApiError(
                503,
                "UPLOAD_STORAGE_UNAVAILABLE",
                "Trailer uploads are busy right now. Please try again in a moment.",
              );
            }
            await fs.setDoc("trailerUploads/" + uploadId, {
              id: uploadId,
              uid: user.uid,
              assetId: params.titleId,
              storagePath,
              bucket: TRAILER_BUCKET,
              contentType,
              declaredSizeBytes: body.sizeBytes,
              status: "uploading",
              expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
              createdAt: new Date().toISOString(),
            });
            return Response.json({ uploadId, signedUrl: data.signedUrl, contentType });
          }

          if (body.action === "finish") {
            const upload = await fs.getDoc("trailerUploads/" + body.uploadId);
            if (
              !upload ||
              upload["uid"] !== user.uid ||
              upload["assetId"] !== params.titleId ||
              typeof upload["storagePath"] !== "string" ||
              Date.parse(String(upload["expiresAt"] ?? "")) < Date.now()
            ) {
              throw new ApiError(
                400,
                "TRAILER_UPLOAD_NOT_FOUND",
                "We couldn't find that trailer upload. Please upload it again.",
              );
            }
            const storagePath = upload["storagePath"] as string;
            const folder = storagePath.slice(0, storagePath.lastIndexOf("/"));
            const filename = storagePath.slice(storagePath.lastIndexOf("/") + 1);
            let found = false;
            for (let attempt = 0; attempt < 6 && !found; attempt++) {
              const { data } = await supabaseAdmin.storage
                .from(TRAILER_BUCKET)
                .list(folder, { limit: 10, search: filename });
              found = !!data?.some((item) => item.name === filename);
              if (!found) await new Promise((resolve) => setTimeout(resolve, 500));
            }
            if (!found) {
              throw new ApiError(
                409,
                "TRAILER_UPLOAD_INCOMPLETE",
                "The trailer didn't finish uploading. Please try again.",
              );
            }
            const now = new Date().toISOString();
            await fs.patchDoc(assetPath, {
              trailerStoragePath: storagePath,
              trailerBucket: TRAILER_BUCKET,
              trailerUrl: null,
              trailerUpdatedAt: now,
              updatedAt: now,
            });
            await fs.patchDoc("trailerUploads/" + body.uploadId, {
              status: "attached",
              attachedAt: now,
            });
            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "title.trailer_uploaded",
              targetType: "contentAsset",
              targetId: params.titleId,
              reason:
                role === "owner" ? "Producer uploaded a trailer" : "Zillionaire uploaded a trailer",
              metadata: { storagePath },
            }).catch(() => undefined);
            return Response.json({ success: true, trailerUrl: trailerPath(params.titleId) });
          }

          // remove
          const now = new Date().toISOString();
          await fs.patchDoc(assetPath, {
            trailerStoragePath: null,
            trailerUrl: null,
            trailerUpdatedAt: now,
            updatedAt: now,
          });
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "title.trailer_removed",
            targetType: "contentAsset",
            targetId: params.titleId,
            reason:
              role === "owner" ? "Producer removed the trailer" : "Zillionaire removed the trailer",
            metadata: {},
          }).catch(() => undefined);
          return Response.json({ success: true, trailerUrl: null });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
