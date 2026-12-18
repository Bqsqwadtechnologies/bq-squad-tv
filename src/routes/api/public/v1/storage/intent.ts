import { createFileRoute } from "@tanstack/react-router";
import { detectUploaderCountry } from "@/lib/server/country-detection";
import { z } from "zod";
import { optionalProductionYearSchema } from "@/lib/production-year";
import { scheduledPublishAtSchema } from "@/lib/title-schedule";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import {
  ensurePlatformLibraryChannel,
  requireAuthorizedChannelUpload,
} from "@/lib/server/producer-upload-access";
import { resolvePlatformAccess } from "@/lib/server/roles";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { isSafeStoragePath } from "@/lib/server/storage/security";
import { writeAuditLog } from "@/lib/server/audit";
import {
  fileBoxDuplicateError,
  fileBoxViewer,
  findFileBoxMatch,
} from "@/lib/server/storage/file-box";
import {
  reserveStorageDestination,
  releaseStorageReservation,
} from "@/lib/server/storage/reservations";
import {
  createStorageUploadTarget,
  loadSourceStorageConfiguration,
} from "@/lib/server/storage/transfers";
import type { StorageReservation } from "@/lib/server/storage/reservations";
import { browserUploadOrigins, ensureBrowserUploadCors } from "@/lib/server/storage/providers";
import { recordUploadDiagnostic } from "@/lib/server/storage/upload-diagnostics";
import {
  validateStorageDestinationMetadata,
  resolveStorageDestinationConfiguration,
} from "@/lib/server/storage/registry";

// Backblaze pool uploads are split into pieces (see storage/multipart), so they can be much
// larger; the primary (Lovable) bucket still takes one request of at most 5 GB.
const MAX_SOURCE_BYTES = 50 * 1024 * 1024 * 1024;
const MAX_SINGLE_REQUEST_BYTES = 5_000_000_000;
const mimeByExtension: Record<string, string[]> = {
  mp4: ["video/mp4"],
  mov: ["video/quicktime"],
  mkv: ["video/x-matroska"],
  webm: ["video/webm"],
};

const bodySchema = z.object({
  channelId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,80}$/)
    .optional(),
  filename: z.string().min(1).max(180),
  title: z.string().trim().min(1).max(200).optional(),
  sizeBytes: z.number().int().positive().max(MAX_SOURCE_BYTES),
  mimeType: z.string().min(1).max(100),
  // Upload fingerprint (see src/lib/media-fingerprint.ts) used to stop the same
  // video from being stored twice. Optional so older app builds keep working.
  fileHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  transcodeProfile: z.enum(["economy", "standard", "high"]).default("standard"),
  mediaType: z.enum(["Movie", "Episode", "Video", "Trailer"]).default("Movie"),
  description: z.string().trim().max(5000).default(""),
  genre: z.string().trim().max(100).default("General"),
  language: z.string().trim().max(50).default("English"),
  ageRating: z.enum(["G", "TV-Y7", "PG-13", "16", "18"]).default("PG-13"),
  seriesId: z.string().trim().max(120).optional(),
  seasonId: z.string().trim().max(120).optional(),
  episodeNumber: z.number().int().positive().optional(),
  ownershipDeclaration: z.boolean().default(false),
  copyrightDeclaration: z.boolean().default(false),
  licenseType: z.enum(["owned", "licensed", "public_domain"]).default("owned"),
  copyrightHolderName: z.string().trim().max(150).default(""),
  // Set by the upload page when a transfer to the pool failed in the browser,
  // so the retry goes to the primary bucket that always accepts browser uploads.
  preferPrimaryStorage: z.boolean().optional(),
  productionYear: optionalProductionYearSchema(),
  posterUrl: z.string().url().max(2048).optional().nullable(),
  scheduledPublishAt: scheduledPublishAtSchema(),
  regionAvailability: z
    .object({
      mode: z.enum(["GLOBAL", "WHITELIST", "BLACKLIST"]),
      countries: z.array(z.string().regex(/^[A-Z]{2}$/)).default([]),
    })
    .optional(),
  territoryCodes: z.array(z.union([z.string().regex(/^[A-Z]{2}$/), z.literal("*")])).optional(),
  directPublish: z.boolean().default(false),
});

function safeFilename(value: string): string {
  const leaf = value.split(/[\\/]/).pop() ?? "";
  const normalized = leaf
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .replace(/\s+/g, "_");
  if (!normalized || normalized === "." || normalized === ".." || normalized.length > 160) {
    throw new ApiError(400, "INVALID_FILENAME", "The upload filename is invalid.");
  }
  return normalized;
}

export const Route = createFileRoute("/api/public/v1/storage/intent")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, bodySchema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "storage-intent:" + user.uid, {
            limit: 10,
            windowMs: 5 * 60_000,
          });
          if (!body.channelId && (!body.ownershipDeclaration || !body.copyrightDeclaration)) {
            throw new ApiError(
              400,
              "RIGHTS_DECLARATION_REQUIRED",
              "Confirm ownership or distribution permission and copyright responsibility before uploading to the platform library.",
            );
          }
          const channelId = body.channelId ?? (await ensurePlatformLibraryChannel(fs, user));
          await requireAuthorizedChannelUpload(fs, channelId, user);

          const filename = safeFilename(body.filename);
          const extension = filename.toLowerCase().split(".").pop() ?? "";
          if (!mimeByExtension[extension]?.includes(body.mimeType.toLowerCase())) {
            throw new ApiError(
              415,
              "UPLOAD_TYPE_NOT_ALLOWED",
              "Only MP4, MOV, MKV and WebM source videos are accepted.",
            );
          }
          const channel = await fs.getDoc("channels/" + channelId);
          if (
            !channel ||
            String(channel["status"] ?? "").toUpperCase() === "SUSPENDED" ||
            channel["deleted"] === true
          ) {
            throw new ApiError(
              404,
              "CHANNEL_NOT_AVAILABLE",
              "This channel is not available for uploads.",
            );
          }

          const access = await resolvePlatformAccess(
            fs,
            user.uid,
            user.email,
            user.customClaims,
            user.emailVerified === true,
          );

          // File Box: never store the same video twice. When it is already
          // stored, the person is pointed at the existing copy instead.
          if (body.fileHash) {
            const existing = await findFileBoxMatch(fs, {
              fileHash: body.fileHash,
              sizeBytes: body.sizeBytes,
            });
            if (existing) throw fileBoxDuplicateError(existing, fileBoxViewer(user.uid, access));
          }

          const assetId = crypto.randomUUID().replace(/-/g, "");
          const path = `producers/${user.uid}/${channelId}/${assetId}/${filename}`;
          if (!isSafeStoragePath(path))
            throw new ApiError(400, "UPLOAD_PATH_INVALID", "The generated upload path is invalid.");

          // Prefer the federated storage pool. When no pool destination can take
          // the file (unverified capacity, health checks pending, routing
          // conflicts), fall back to the original private source bucket so
          // uploads keep working instead of telling people storage is full.
          let reservation: StorageReservation | null = null;
          if (!body.preferPrimaryStorage)
            try {
              reservation = await reserveStorageDestination(fs, {
                purpose: "source_media",
                incomingBytes: body.sizeBytes,
                reservationId: assetId,
                ttlMs: 2 * 60 * 60_000,
                // Silently route to the nearest healthy bucket for this uploader.
                uploaderCountry: await detectUploaderCountry(request),
              });
            } catch (reservationError) {
              if (reservationError instanceof ApiError && reservationError.status === 400)
                throw reservationError;
              console.warn(
                "[storage-intent] Storage pool unavailable; using the primary source bucket",
                reservationError instanceof ApiError
                  ? reservationError.code
                  : String(reservationError),
              );
              reservation = null;
            }
          try {
            let configuration;
            let destinationId: string | null = null;
            if (reservation) {
              const rawDestination = await fs.getDoc(
                "storageDestinations/" + reservation.destinationId,
              );
              if (!rawDestination)
                throw new ApiError(
                  503,
                  "STORAGE_DESTINATION_MISSING",
                  "The selected storage destination is unavailable.",
                );
              configuration = resolveStorageDestinationConfiguration(
                validateStorageDestinationMetadata({
                  ...rawDestination,
                  destinationId: reservation.destinationId,
                }),
              );
              destinationId = reservation.destinationId;
              // The browser uploads straight to this bucket, so it must allow
              // this website. If that can't be set, use the primary bucket.
              const cors = await ensureBrowserUploadCors(
                configuration,
                browserUploadOrigins(request),
              );
              if (cors.step !== "cached" && cors.step !== "not_needed")
                await recordUploadDiagnostic(fs, {
                  uid: user.uid,
                  flow: "zillionaire",
                  stage: "cors_setup",
                  attempt: "pool",
                  outcome: cors.ok ? "ok" : "failed",
                  storage:
                    configuration.credentials?.endpoint ?? configuration.credentials?.url ?? null,
                  providerType: configuration.metadata.providerType,
                  destinationId: reservation.destinationId,
                  assetId,
                  httpStatus: cors.status ?? null,
                  errorKind: cors.step,
                  detail: cors.detail ?? null,
                });
              if (!cors.ok) {
                await releaseStorageReservation(fs, reservation.reservationId).catch(
                  () => undefined,
                );
                reservation = null;
                destinationId = null;
                configuration = await loadSourceStorageConfiguration(fs, {
                  sourceBucket: "bq-sqwad-source-media",
                });
              }
            } else {
              configuration = await loadSourceStorageConfiguration(fs, {
                sourceBucket: "bq-sqwad-source-media",
              });
            }
            const metadata = configuration.metadata;
            const multipartAvailable = metadata.providerType === "backblaze_b2";
            if (!multipartAvailable && body.sizeBytes > MAX_SINGLE_REQUEST_BYTES)
              throw new ApiError(
                413,
                "UPLOAD_TOO_LARGE",
                "Videos over 5 GB need the Backblaze storage pool, which is not available right now. Please try again shortly.",
              );
            const target = await createStorageUploadTarget(configuration, path, 900);
            const now = new Date();
            const expiresAt = new Date(
              now.getTime() + target.expiresInSeconds * 1000,
            ).toISOString();

            const isPlatform =
              channelId === "bq_sqwad_library" ||
              channel?.["ownerUid"] === "platform" ||
              channel?.["type"] === "platform";
            // Every upload, including the owner's, waits in Zillionaire → Approvals and only
            // goes live after it is approved there. Direct publishing is switched off.
            const directPublish = false;

            const regionMode = body.regionAvailability?.mode || "GLOBAL";
            const selectedCountries = body.regionAvailability?.countries || [];
            const territoryCodes =
              body.territoryCodes ||
              (regionMode === "WHITELIST" && selectedCountries.length ? selectedCountries : ["*"]);

            await fs.setDoc(
              "contentAssets/" + assetId,
              {
                channelId,
                ownerUid: user.uid,
                isPlatformAsset: isPlatform,
                directPublish,
                regionAvailability: body.regionAvailability || { mode: "GLOBAL", countries: [] },
                sourceDestinationId: destinationId,
                sourceBucket: metadata.bucketName,
                sourcePath: path,
                sourceObjectKey: path,
                sourceObjectPrefix: path.slice(0, path.lastIndexOf("/")),
                objectPrefix: path.slice(0, path.lastIndexOf("/")),
                streamDestinationId: null,
                streamReplicaIds: [],
                streamObjectPrefix: null,
                posterDestinationId: null,
                thumbnailDestinationId: null,
                sourceFilename: filename,
                title:
                  body.title?.trim() || filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "),
                mediaType: body.mediaType,
                description: body.description,
                genre: body.genre,
                language: body.language,
                ageRating: body.ageRating,
                contentRating: body.ageRating,
                seriesId: body.seriesId ?? null,
                seasonId: body.seasonId ?? null,
                episodeNumber: body.episodeNumber ?? null,
                ownershipDeclaration: body.ownershipDeclaration,
                copyrightDeclaration: body.copyrightDeclaration,
                licenseType: body.licenseType,
                copyrightHolderName:
                  body.copyrightHolderName || (isPlatform ? "BQ SQWAD TV" : "Producer"),
                license: {
                  status: isPlatform ? "verified" : "pending",
                  verificationStatus: isPlatform ? "verified" : "pending",
                  commercialStreamingAllowed: true,
                  payPerMinuteAllowed: true,
                  licenseType: body.licenseType,
                  copyrightHolderName:
                    body.copyrightHolderName || (isPlatform ? "BQ SQWAD TV" : "Producer"),
                  ownershipDeclaration: body.ownershipDeclaration,
                  copyrightDeclaration: body.copyrightDeclaration,
                  territoryCodes,
                  platforms: ["android", "web", "android_tv"],
                  validFrom: now.toISOString(),
                  validUntil: new Date(now.getTime() + 10 * 365 * 24 * 3600 * 1000).toISOString(),
                },
                productionYear: body.productionYear ?? null,
                posterUrl: body.posterUrl || null,
                scheduledPublishAt: body.scheduledPublishAt || null,
                contentStatus: "draft",
                declaredSizeBytes: body.sizeBytes,
                declaredMimeType: body.mimeType.toLowerCase(),
                clientFileHash: body.fileHash ?? null,
                storageReservationId: reservation?.reservationId ?? null,
                storageReservationBytes: reservation?.reservedBytes ?? 0,
                status: "uploading",
                deliveryMode: "bq_hosted",
                transcodeProfile: body.transcodeProfile,
                createdAt: now.toISOString(),
                uploadExpiresAt: expiresAt,
                uploadTokenLifetimeSeconds: target.expiresInSeconds,
              },
              { mustNotExist: true },
            );
            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "content.upload_intent_created",
              targetType: "contentAsset",
              targetId: assetId,
              reason: "Authorized channel source upload",
              metadata: {
                channelId,
                sizeBytes: body.sizeBytes,
                extension,
                destinationId: destinationId ?? "legacy_lovable_source",
              },
            });
            return Response.json(
              {
                assetId,
                path,
                bucket: metadata.bucketName,
                destinationId: destinationId ?? "legacy_lovable_source",
                providerType: metadata.providerType,
                signedUrl: target.signedUrl,
                ...(target.token ? { token: target.token } : {}),
                expiresAt,
                method: target.method,
                uploadMode: "signed_put",
                // The browser may instead send large files in parallel pieces.
                multipartAvailable,
                resumableEndpoint: null,
                resumableSignatureHeader: null,
              },
              { status: 201 },
            );
          } catch (error) {
            if (reservation) {
              await releaseStorageReservation(fs, reservation.reservationId).catch(() => undefined);
            }
            await recordUploadDiagnostic(fs, {
              uid: user.uid,
              flow: "zillionaire",
              stage: "intent",
              attempt: body.preferPrimaryStorage ? "primary" : reservation ? "pool" : "primary",
              outcome: "failed",
              assetId,
              totalBytes: body.sizeBytes,
              httpStatus: error instanceof ApiError ? error.status : 500,
              errorKind: error instanceof ApiError ? error.code : "UNEXPECTED",
            });
            throw error;
          }
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
