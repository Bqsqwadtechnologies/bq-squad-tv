import { createFileRoute } from "@tanstack/react-router";
import { detectUploaderCountry } from "@/lib/server/country-detection";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requirePlatformRole, resolvePlatformAccess } from "@/lib/server/roles";
import { requireApprovedKyc } from "@/lib/server/access";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { isSafeStoragePath } from "@/lib/server/storage/security";
import {
  fileBoxDuplicateError,
  fileBoxViewer,
  findFileBoxMatch,
} from "@/lib/server/storage/file-box";
import {
  releaseStorageReservation,
  reserveStorageDestination,
  type StorageReservation,
} from "@/lib/server/storage/reservations";
import {
  resolveStorageDestinationConfiguration,
  validateStorageDestinationMetadata,
} from "@/lib/server/storage/registry";
import { createStorageUploadTarget } from "@/lib/server/storage/transfers";
import { browserUploadOrigins, ensureBrowserUploadCors } from "@/lib/server/storage/providers";
import { recordUploadDiagnostic } from "@/lib/server/storage/upload-diagnostics";

const schema = z.object({
  filename: z.string().trim().min(1).max(200),
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(50 * 1024 * 1024 * 1024),
  mediaKind: z.enum(["video", "poster", "backdrop", "trailer", "subtitles", "evidence"]),
  contentType: z.string().trim().min(1).max(100).optional(),
  fileHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  // Retry after a browser transfer to the pool failed: use the primary bucket.
  preferPrimaryStorage: z.boolean().optional(),
});

export const Route = createFileRoute("/api/public/v1/producer/uploads/session")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requirePlatformRole(fs, user, "producer");
          await requireApprovedKyc(fs, user.uid, "producer");

          await enforceRateLimit(fs, "producer-upload-session:" + user.uid, {
            limit: 30,
            windowMs: 60 * 60_000,
          });

          const body = await parseBody(request, schema);
          const leaf = body.filename.split(/[\\/]/).pop() ?? "";
          const sanitizedFilename = leaf
            .normalize("NFKC")
            .replace(/[^A-Za-z0-9._-]/g, "_")
            .slice(0, 120);

          if (!sanitizedFilename || sanitizedFilename === "." || sanitizedFilename === "..") {
            throw new ApiError(400, "FILENAME_INVALID", "The filename is invalid.");
          }

          const uploadSessionId = crypto.randomUUID().replace(/-/g, "");
          const storagePath = `producers/${user.uid}/uploads/${uploadSessionId}/${sanitizedFilename}`;

          if (!isSafeStoragePath(storagePath)) {
            throw new ApiError(400, "STORAGE_PATH_INVALID", "The storage path is invalid.");
          }

          const allowedTypes: Record<string, string[]> = {
            video: ["video/mp4", "video/quicktime", "video/x-matroska", "video/webm"],
            evidence: ["application/pdf", "image/jpeg", "image/png", "image/webp"],
            // Optional free trailer (about five minutes), kept in the private primary bucket.
            trailer: ["video/mp4", "video/quicktime", "video/webm"],
          };
          const inferredType: Record<string, string> = {
            mp4: "video/mp4",
            mov: "video/quicktime",
            mkv: "video/x-matroska",
            webm: "video/webm",
            pdf: "application/pdf",
            jpg: "image/jpeg",
            jpeg: "image/jpeg",
            png: "image/png",
            webp: "image/webp",
          };
          const extension = sanitizedFilename.toLowerCase().split(".").pop() || "";
          const contentType = (body.contentType || inferredType[extension] || "").toLowerCase();
          if (!allowedTypes[body.mediaKind]?.includes(contentType)) {
            throw new ApiError(415, "UPLOAD_TYPE_NOT_ALLOWED", "This file type is not supported.");
          }
          const maxSize =
            body.mediaKind === "video"
              ? 50 * 1024 * 1024 * 1024
              : body.mediaKind === "trailer"
                ? 1_000_000_000
                : 25_000_000;
          if (body.sizeBytes > maxSize) {
            throw new ApiError(
              413,
              "UPLOAD_TOO_LARGE",
              "This file is larger than the supported limit.",
            );
          }

          // File Box: the same video is never stored twice.
          if (body.mediaKind === "video" && body.fileHash) {
            const existing = await findFileBoxMatch(fs, {
              fileHash: body.fileHash,
              sizeBytes: body.sizeBytes,
            });
            if (existing) {
              const access = await resolvePlatformAccess(
                fs,
                user.uid,
                user.email,
                user.customClaims,
                user.emailVerified === true,
              );
              throw fileBoxDuplicateError(existing, fileBoxViewer(user.uid, access));
            }
          }

          // Videos go to the shared storage pool automatically (the next
          // location with room is chosen, and full locations are skipped).
          // Small files such as rights evidence stay in the private primary
          // bucket, which is also the fallback if the pool cannot take a video.
          let reservation: StorageReservation | null = null;
          let destinationId: string | null = null;
          let bucketName = "bq-sqwad-source-media";
          let signedUrl = "";
          let signedToken: string | undefined;
          if (body.mediaKind === "video" && !body.preferPrimaryStorage) {
            try {
              reservation = await reserveStorageDestination(fs, {
                purpose: "source_media",
                incomingBytes: body.sizeBytes,
                reservationId: uploadSessionId,
                ttlMs: 2 * 60 * 60_000,
                // Silently route to the nearest healthy bucket for this uploader.
                uploaderCountry: await detectUploaderCountry(request),
              });
              const raw = await fs.getDoc("storageDestinations/" + reservation.destinationId);
              if (!raw)
                throw new ApiError(
                  503,
                  "STORAGE_DESTINATION_MISSING",
                  "Storage destination unavailable.",
                );
              const configuration = resolveStorageDestinationConfiguration(
                validateStorageDestinationMetadata({
                  ...raw,
                  destinationId: reservation.destinationId,
                }),
              );
              const cors = await ensureBrowserUploadCors(
                configuration,
                browserUploadOrigins(request),
              );
              if (cors.step !== "cached" && cors.step !== "not_needed")
                await recordUploadDiagnostic(fs, {
                  uid: user.uid,
                  flow: "producer",
                  stage: "cors_setup",
                  attempt: "pool",
                  outcome: cors.ok ? "ok" : "failed",
                  storage:
                    configuration.credentials?.endpoint ?? configuration.credentials?.url ?? null,
                  providerType: configuration.metadata.providerType,
                  destinationId: reservation.destinationId,
                  uploadSessionId,
                  httpStatus: cors.status ?? null,
                  errorKind: cors.step,
                  detail: cors.detail ?? null,
                });
              if (!cors.ok)
                throw new ApiError(
                  503,
                  "STORAGE_BROWSER_UPLOADS_BLOCKED",
                  "This storage location does not accept browser uploads.",
                );
              const target = await createStorageUploadTarget(configuration, storagePath, 3600);
              destinationId = reservation.destinationId;
              bucketName = configuration.metadata.bucketName;
              signedUrl = target.signedUrl;
              signedToken = target.token;
            } catch (poolError) {
              if (reservation) {
                await releaseStorageReservation(fs, reservation.reservationId).catch(
                  () => undefined,
                );
              }
              reservation = null;
              destinationId = null;
              bucketName = "bq-sqwad-source-media";
              console.warn(
                "[producer-upload] Storage pool unavailable; using the primary source bucket",
                poolError instanceof ApiError ? poolError.code : String(poolError).slice(0, 120),
              );
            }
          }
          if (!signedUrl && body.sizeBytes > 5_000_000_000)
            throw new ApiError(
              413,
              "UPLOAD_TOO_LARGE",
              "Videos over 5 GB need the Backblaze storage pool, which is not available right now. Please try again shortly.",
            );
          if (!signedUrl) {
            const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
            const { data: signed, error: signedError } = await supabaseAdmin.storage
              .from("bq-sqwad-source-media")
              .createSignedUploadUrl(storagePath, { upsert: false });
            if (signedError || !signed?.signedUrl || !signed.token) {
              console.error(
                "[producer-upload] Could not create signed upload session",
                signedError?.message,
              );
              throw new ApiError(
                503,
                "UPLOAD_STORAGE_UNAVAILABLE",
                "Secure uploads are temporarily unavailable. Please try again later.",
              );
            }
            signedUrl = signed.signedUrl;
            signedToken = signed.token;
          }

          const expiresAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString();

          await fs.setDoc(`producerUploadSessions/${uploadSessionId}`, {
            id: uploadSessionId,
            uid: user.uid,
            storagePath,
            mediaKind: body.mediaKind,
            declaredSizeBytes: body.sizeBytes,
            contentType,
            filename: sanitizedFilename,
            bucket: bucketName,
            destinationId,
            storageReservationId: reservation?.reservationId ?? null,
            clientFileHash: body.fileHash ?? null,
            status: "uploading",
            expiresAt,
            createdAt: new Date().toISOString(),
          });

          return Response.json(
            {
              uploadSessionId,
              storagePath,
              signedUrl,
              ...(signedToken ? { token: signedToken } : {}),
              method: "PUT",
              filename: sanitizedFilename,
              mediaKind: body.mediaKind,
              contentType,
              expiresInSeconds: 7200,
              multipartAvailable: destinationId !== null,
            },
            { status: 201, headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
