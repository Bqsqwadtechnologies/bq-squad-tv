import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireAuthorizedChannelUpload } from "@/lib/server/producer-upload-access";
import { requirePlatformRole } from "@/lib/server/roles";
import {
  loadSourceStorageConfiguration,
  createB2PartUploadUrls,
} from "@/lib/server/storage/transfers";
import {
  validateStorageDestinationMetadata,
  resolveStorageDestinationConfiguration,
  type StorageDestinationConfiguration,
} from "@/lib/server/storage/registry";
import {
  MULTIPART_SIGN_BATCH,
  abortB2MultipartUpload,
  completeB2MultipartUpload,
  planMultipartUpload,
  startB2MultipartUpload,
} from "@/lib/server/storage/multipart";

/**
 * Split (multipart) uploads for large videos.
 *
 * start    → storage opens an upload; returns piece size and count
 * sign     → signed links for a batch of pieces (each link valid for an hour)
 * complete → server checks every piece arrived and joins them into the final file
 * abort    → cancels and frees the stored pieces
 *
 * After "complete", the usual finish call (storage/complete or producer/uploads/complete)
 * verifies the file exactly as it does for single-request uploads.
 */

const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asset"), id: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/) }),
  z.object({ kind: z.literal("producer_session"), id: z.string().regex(/^[A-Za-z0-9]{1,80}$/) }),
]);

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), target }).strict(),
  z
    .object({
      action: z.literal("sign"),
      target,
      uploadId: z.string().min(1).max(1024),
      partNumbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(MULTIPART_SIGN_BATCH),
    })
    .strict(),
  z
    .object({ action: z.literal("complete"), target, uploadId: z.string().min(1).max(1024) })
    .strict(),
  z.object({ action: z.literal("abort"), target, uploadId: z.string().min(1).max(1024) }).strict(),
]);

/** Large uploads get longer to finish than the single-request link allowed. */
const MULTIPART_WINDOW_MS = 12 * 60 * 60_000;

type Loaded = {
  docPath: string;
  doc: Record<string, unknown>;
  key: string;
  sizeBytes: number;
  contentType: string;
  configuration: StorageDestinationConfiguration;
  expiryField: "uploadExpiresAt" | "expiresAt";
};

const typeByExtension: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  webm: "video/webm",
};

async function loadTarget(
  fs: Firestore,
  user: Awaited<ReturnType<typeof requireUser>>,
  t: z.infer<typeof target>,
): Promise<Loaded> {
  if (t.kind === "asset") {
    const docPath = "contentAssets/" + t.id;
    const asset = await fs.getDoc(docPath);
    if (!asset || asset["ownerUid"] !== user.uid)
      throw new ApiError(404, "UPLOAD_NOT_FOUND", "This upload does not exist.");
    if (asset["status"] !== "uploading")
      throw new ApiError(
        409,
        "UPLOAD_NOT_PENDING",
        "This upload is no longer awaiting completion.",
      );
    const channelId = typeof asset["channelId"] === "string" ? asset["channelId"] : "";
    await requireAuthorizedChannelUpload(fs, channelId, user);
    const path = typeof asset["sourcePath"] === "string" ? asset["sourcePath"] : "";
    const key = typeof asset["sourceObjectKey"] === "string" ? asset["sourceObjectKey"] : path;
    if (!path.startsWith(`producers/${user.uid}/${channelId}/${t.id}/`) || !key)
      throw new ApiError(409, "UPLOAD_METADATA_INVALID", "The upload metadata is invalid.");
    const ext = key.toLowerCase().split(".").pop() || "";
    return {
      docPath,
      doc: asset,
      key,
      sizeBytes: Number(asset["declaredSizeBytes"]) || 0,
      contentType:
        typeof asset["declaredMimeType"] === "string" && asset["declaredMimeType"]
          ? (asset["declaredMimeType"] as string)
          : typeByExtension[ext] || "application/octet-stream",
      configuration: await loadSourceStorageConfiguration(fs, asset),
      expiryField: "uploadExpiresAt",
    };
  }
  await requirePlatformRole(fs, user, "producer");
  const docPath = "producerUploadSessions/" + t.id;
  const session = await fs.getDoc(docPath);
  if (!session || session["uid"] !== user.uid || session["status"] !== "uploading")
    throw new ApiError(
      404,
      "UPLOAD_SESSION_NOT_FOUND",
      "That upload session is no longer available.",
    );
  const key = String(session["storagePath"] || "");
  const destinationId =
    typeof session["destinationId"] === "string" ? session["destinationId"] : "";
  if (!key.startsWith(`producers/${user.uid}/uploads/${t.id}/`))
    throw new ApiError(
      403,
      "UPLOAD_PATH_INVALID",
      "The uploaded file does not match this account.",
    );
  if (!destinationId)
    throw new ApiError(409, "MULTIPART_NOT_SUPPORTED", "This storage does not take split uploads.");
  const raw = await fs.getDoc("storageDestinations/" + destinationId);
  if (!raw)
    throw new ApiError(503, "STORAGE_DESTINATION_MISSING", "Storage destination unavailable.");
  return {
    docPath,
    doc: session,
    key,
    sizeBytes: Number(session["declaredSizeBytes"]) || 0,
    contentType: String(session["contentType"] || "application/octet-stream"),
    configuration: resolveStorageDestinationConfiguration(
      validateStorageDestinationMetadata({ ...raw, destinationId }),
    ),
    expiryField: "expiresAt",
  };
}

function assertNotExpired(loaded: Loaded): void {
  const value = loaded.doc[loaded.expiryField];
  const expiresAt = typeof value === "string" ? Date.parse(value) : 0;
  if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt)
    throw new ApiError(410, "UPLOAD_INTENT_EXPIRED", "The upload authorization has expired.");
}

function assertUploadId(loaded: Loaded, uploadId: string): void {
  if (loaded.doc["multipartUploadId"] !== uploadId)
    throw new ApiError(
      409,
      "MULTIPART_UPLOAD_MISMATCH",
      "This upload was restarted. Please try again.",
    );
}

export const Route = createFileRoute("/api/public/v1/storage/multipart")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, schema);
          const fs = await Firestore.create();
          const loaded = await loadTarget(fs, user, body.target);
          const headers = { "cache-control": "no-store" };

          if (body.action === "start") {
            assertNotExpired(loaded);
            const plan = planMultipartUpload(loaded.sizeBytes);
            const previous =
              typeof loaded.doc["multipartUploadId"] === "string"
                ? (loaded.doc["multipartUploadId"] as string)
                : "";
            if (previous) await abortB2MultipartUpload(loaded.configuration, loaded.key, previous);
            const uploadId = await startB2MultipartUpload(
              loaded.configuration,
              loaded.key,
              loaded.contentType,
            );
            const expiresAt = new Date(Date.now() + MULTIPART_WINDOW_MS).toISOString();
            await fs.patchDoc(loaded.docPath, {
              multipartUploadId: uploadId,
              multipartPartSize: plan.partSize,
              multipartPartCount: plan.partCount,
              multipartStartedAt: new Date().toISOString(),
              [loaded.expiryField]: expiresAt,
            });
            return Response.json({ uploadId, ...plan, expiresAt }, { headers });
          }

          assertUploadId(loaded, body.uploadId);

          if (body.action === "abort") {
            await abortB2MultipartUpload(loaded.configuration, loaded.key, body.uploadId);
            await fs.patchDoc(loaded.docPath, { multipartUploadId: null });
            return Response.json({ aborted: true }, { headers });
          }

          assertNotExpired(loaded);
          const partCount = Number(loaded.doc["multipartPartCount"]) || 0;

          if (body.action === "sign") {
            if (body.partNumbers.some((n) => n > partCount))
              throw new ApiError(
                400,
                "MULTIPART_PART_INVALID",
                "That upload piece does not exist.",
              );
            const parts = await createB2PartUploadUrls(
              loaded.configuration,
              loaded.key,
              body.uploadId,
              [...new Set(body.partNumbers)],
              3600,
            );
            return Response.json({ parts, expiresInSeconds: 3600 }, { headers });
          }

          await completeB2MultipartUpload(loaded.configuration, loaded.key, body.uploadId, {
            partCount,
            sizeBytes: loaded.sizeBytes,
          });
          await fs.patchDoc(loaded.docPath, {
            multipartUploadId: null,
            multipartCompletedAt: new Date().toISOString(),
          });
          return Response.json({ completed: true }, { headers });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
