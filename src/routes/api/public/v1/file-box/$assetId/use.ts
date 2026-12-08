import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { optionalProductionYearSchema } from "@/lib/production-year";
import { scheduledPublishAtSchema } from "@/lib/title-schedule";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { resolvePlatformAccess } from "@/lib/server/roles";
import { requireAuthorizedChannelUpload } from "@/lib/server/producer-upload-access";
import { writeAuditLog } from "@/lib/server/audit";
import {
  assetHoldsStoredSource,
  canReuseFileBoxItem,
  fileBoxViewer,
  toFileBoxItem,
} from "@/lib/server/storage/file-box";

/**
 * Moves a video that is already in the File Box into a new listing (new
 * title, movie/episode, channel or series slot) without uploading or copying
 * the file again. The stored source stays exactly where it is.
 */
const bodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(5000).optional(),
  mediaType: z.enum(["Movie", "Episode", "Video", "Trailer"]).optional(),
  genre: z.string().trim().max(100).optional(),
  language: z.string().trim().max(50).optional(),
  ageRating: z.enum(["G", "TV-Y7", "PG-13", "16", "18"]).optional(),
  channelId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,80}$/)
    .optional(),
  seriesId: z.string().trim().max(120).optional(),
  seasonId: z.string().trim().max(120).optional(),
  episodeNumber: z.number().int().positive().optional(),
  productionYear: optionalProductionYearSchema(),
  posterUrl: z.string().url().max(2048).optional().nullable(),
  scheduledPublishAt: scheduledPublishAtSchema(),
});

export const Route = createFileRoute("/api/public/v1/file-box/$assetId/use")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          const assetId = params.assetId;
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId)) {
            throw new ApiError(
              404,
              "FILE_BOX_ITEM_NOT_FOUND",
              "We couldn't find that video in your File Box.",
            );
          }
          const body = await parseBody(request, bodySchema);
          const fs = await Firestore.create();
          const asset = await fs.getDoc("contentAssets/" + assetId);
          const access = await resolvePlatformAccess(
            fs,
            user.uid,
            user.email,
            user.customClaims,
            user.emailVerified === true,
          );
          const viewer = fileBoxViewer(user.uid, access);
          // Rejected titles have their stored files removed. Say so plainly instead of the
          // generic "couldn't find" message, which read like a storage outage.
          if (
            asset &&
            String(asset["ownerUid"] ?? "") === user.uid &&
            asset["filesRemovedAt"] &&
            asset["filesRemovedReason"] === "rejected"
          ) {
            throw new ApiError(
              410,
              "FILE_BOX_ITEM_REJECTED",
              "This video was rejected and its file was removed from storage. Upload the video again to resubmit it.",
            );
          }
          if (
            !asset ||
            !assetHoldsStoredSource(asset) ||
            !canReuseFileBoxItem(
              {
                ownerUid: String(asset["ownerUid"] ?? ""),
                isPlatformAsset: asset["isPlatformAsset"] === true,
              },
              viewer,
            )
          ) {
            throw new ApiError(
              404,
              "FILE_BOX_ITEM_NOT_FOUND",
              "We couldn't find that video in your File Box.",
            );
          }
          if (String(asset["status"] ?? "").toUpperCase() === "DELETED") {
            throw new ApiError(
              409,
              "FILE_BOX_ITEM_IN_RECOVERY",
              "This video is in deleted content. Restore it first, then use it again.",
            );
          }
          await assertReusableSourceStillStored(fs, assetId, asset);
          if (body.channelId && body.channelId !== asset["channelId"]) {
            await requireAuthorizedChannelUpload(fs, body.channelId, user);
          }
          if (
            body.mediaType === "Episode" &&
            (!body.seriesId || !body.seasonId || !body.episodeNumber)
          ) {
            throw new ApiError(
              400,
              "EPISODE_SLOT_REQUIRED",
              "Choose a series, season and episode number for this episode.",
            );
          }

          const now = new Date().toISOString();
          const changes: Record<string, unknown> = {
            updatedAt: now,
            reusedFromFileBoxAt: now,
            reusedBy: user.uid,
          };
          for (const key of [
            "title",
            "description",
            "mediaType",
            "genre",
            "language",
            "ageRating",
            "channelId",
            "productionYear",
            "posterUrl",
            "scheduledPublishAt",
          ] as const) {
            if (body[key] !== undefined) changes[key] = body[key];
          }
          if (body.ageRating) changes["contentRating"] = body.ageRating;
          if (body.mediaType === "Episode") {
            changes["seriesId"] = body.seriesId;
            changes["seasonId"] = body.seasonId;
            changes["episodeNumber"] = body.episodeNumber;
          } else if (body.mediaType) {
            changes["seriesId"] = null;
            changes["seasonId"] = null;
            changes["episodeNumber"] = null;
          }
          await fs.patchDoc("contentAssets/" + assetId, changes);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "content.file_box_reused",
            targetType: "contentAsset",
            targetId: assetId,
            reason: "Reused a stored video from the File Box instead of uploading it again",
            metadata: {
              fields: Object.keys(changes).filter(
                (key) => !["updatedAt", "reusedFromFileBoxAt", "reusedBy"].includes(key),
              ),
            },
          });
          const updated = await fs.getDoc("contentAssets/" + assetId);
          return Response.json({
            success: true,
            item: toFileBoxItem({ ...(updated ?? asset), __id: assetId }),
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});

/**
 * Confirms the video file really exists in private storage before a listing is reused.
 * Without this, a listing whose file was never uploaded (or was removed) could be reused and
 * then fail later with "the uploaded video file is no longer in storage".
 */
async function assertReusableSourceStillStored(
  fs: Firestore,
  assetId: string,
  asset: Record<string, unknown>,
): Promise<void> {
  const keyOf = (row: Record<string, unknown>) =>
    typeof row["sourceObjectKey"] === "string"
      ? (row["sourceObjectKey"] as string)
      : typeof row["sourcePath"] === "string"
        ? (row["sourcePath"] as string)
        : "";
  const candidates: Record<string, unknown>[] = [asset];
  const originalId =
    typeof asset["duplicateOfAssetId"] === "string" ? (asset["duplicateOfAssetId"] as string) : "";
  if (originalId) {
    const original = await fs.getDoc("contentAssets/" + originalId).catch(() => null);
    if (original) candidates.push(original);
  }
  let sawMissing = false;
  for (const row of candidates) {
    const key = keyOf(row);
    if (!key) continue;
    try {
      const { inspectStorageObject, loadSourceStorageConfiguration } =
        await import("@/lib/server/storage/transfers");
      await inspectStorageObject(await loadSourceStorageConfiguration(fs, row), key);
      return;
    } catch (error) {
      if (error instanceof ApiError && error.code === "UPLOAD_OBJECT_MISSING") {
        sawMissing = true;
        continue;
      }
      // Storage is temporarily unreachable: don't block reuse on an inconclusive check.
      return;
    }
  }
  if (sawMissing || candidates.every((row) => !keyOf(row))) {
    // Mark it so the next upload of the same video is accepted as a fresh upload instead of
    // being offered this broken copy again.
    await fs
      .patchDoc("contentAssets/" + assetId, { sourceMissingAt: new Date().toISOString() })
      .catch(() => undefined);
    throw new ApiError(
      410,
      "FILE_BOX_SOURCE_MISSING",
      "This video's file isn't in storage anymore, so it can't be reused. Upload the video again.",
    );
  }
}
