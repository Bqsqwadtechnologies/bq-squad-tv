import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { resolvePlatformAccess } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { fileBoxViewer } from "@/lib/server/storage/file-box";
import { removeTitleCompletely } from "@/lib/server/storage/remove-title";

const bodySchema = z.object({
  /** Must be sent explicitly so a stray request never removes a video. */
  confirm: z.literal(true),
});

/**
 * Permanently deletes one File Box video: its stored files (source, stream files, artwork and
 * rights evidence), its catalogue record and its processing job. The platform owner and video
 * staff can delete any item; an uploader can delete their own video while it is not live.
 */
export const Route = createFileRoute("/api/public/v1/file-box/$assetId/delete")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          const assetId = params.assetId;
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId)) {
            throw new ApiError(404, "FILE_BOX_ITEM_NOT_FOUND", "We couldn't find that video.");
          }
          await parseBody(request, bodySchema);
          const fs = await Firestore.create();
          const asset = await fs.getDoc("contentAssets/" + assetId);
          if (!asset) {
            throw new ApiError(404, "FILE_BOX_ITEM_NOT_FOUND", "We couldn't find that video.");
          }
          const access = await resolvePlatformAccess(
            fs,
            user.uid,
            user.email,
            user.customClaims,
            user.emailVerified === true,
          );
          const viewer = fileBoxViewer(user.uid, access);
          const isUploader = String(asset["ownerUid"] ?? "") === user.uid;
          const isLive = asset["published"] === true || asset["contentStatus"] === "published";
          if (!viewer.isOwner && !(isUploader && !isLive)) {
            throw new ApiError(
              403,
              "FILE_BOX_DELETE_FORBIDDEN",
              isUploader
                ? "This video is live. Ask the platform owner to take it down first."
                : "You can only delete your own videos.",
            );
          }

          const purge = await removeTitleCompletely(fs, assetId, asset);

          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "content.file_box_deleted",
            targetType: "contentAsset",
            targetId: assetId,
            reason: "Deleted a video from the File Box",
            metadata: {
              title: String(asset["title"] ?? ""),
              objectsDeleted: purge.objectsDeleted,
              bytesFreed: purge.bytesFreed,
              storageErrorCount: purge.errors.length,
            },
          }).catch(() => {});

          return Response.json({
            success: true,
            assetId,
            objectsDeleted: purge.objectsDeleted,
            bytesFreed: purge.bytesFreed,
            storageWarnings: purge.errors.slice(0, 5),
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
