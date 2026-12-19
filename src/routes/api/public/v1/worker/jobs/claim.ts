import { createFileRoute } from "@tanstack/react-router";
import { markTranscodeFailed } from "@/lib/server/progressive-playback";
import { isTitleRemoved } from "@/lib/server/content-safety";
import { ApiError, Firestore, type FirestoreWrite } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { requireVideoWorker } from "@/lib/server/video-worker-auth";
import {
  reserveStorageDestination,
  releaseStorageReservation,
} from "@/lib/server/storage/reservations";
import { estimateReservedBytes } from "@/lib/server/storage/routing";
import {
  resolveStorageDestinationConfiguration,
  validateStorageDestinationMetadata,
} from "@/lib/server/storage/registry";
import {
  loadSourceStorageConfiguration,
  createStorageDownloadTarget,
} from "@/lib/server/storage/transfers";
import { videoWorkerLeaseExpiry, videoWorkerRetryIsDue } from "@/lib/server/video-worker-policy";
import { getModalSpendSnapshot } from "@/lib/server/modal-spend";
import { getPlatformFlags } from "@/lib/server/flags";

/** Errors caused by the shared streaming-output storage, which block every queued title alike. */
const STORAGE_WIDE_CODES = new Set([
  "STORAGE_CAPACITY_UNAVAILABLE",
  "STORAGE_ROUTING_CONFLICT",
  "STORAGE_CURSOR_UNAVAILABLE",
  "HLS_DESTINATION_MISSING",
  "HLS_DESTINATION_MISCONFIGURED",
]);

export const Route = createFileRoute("/api/public/v1/worker/jobs/claim")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const fs = await Firestore.create();
          const workerId = await requireVideoWorker(request, fs);
          const flags = await getPlatformFlags(fs);
          if (flags.serverVideoConversion !== true) {
            // Server conversion is switched off: hand out no work so Modal stays idle.
            await fs
              .setDoc("videoWorkerStatus/claim", {
                lastPollAt: new Date().toISOString(),
                workerId,
                outcome: "paused_conversion_off",
                assetId: null,
                queuedCount: null,
                dueCount: null,
                skipped: [],
              })
              .catch(() => undefined);
            return Response.json({ job: null, paused: true, reason: "SERVER_CONVERSION_OFF" });
          }
          // Equality-only query (no composite index needed); oldest first is applied here.
          const queued = (
            await fs.query("videoTranscodeJobs", {
              filters: [{ field: "status", op: "EQUAL", value: "queued" }],
              limit: 50,
            })
          )
            .sort((a, b) =>
              String(a["createdAt"] ?? "").localeCompare(String(b["createdAt"] ?? "")),
            )
            .slice(0, 25);
          const processing = await fs.query("videoTranscodeJobs", {
            filters: [{ field: "status", op: "EQUAL", value: "processing" }],
            limit: 100,
          });
          const now = new Date();
          // Matches the Modal transcode container limit. Never hand out more work than there are
          // free slots, or a spawned job could wait in Modal until its lease lapses.
          const maxActive = Math.max(
            1,
            Math.min(50, Number(process.env["VIDEO_WORKER_MAX_ACTIVE"] ?? "10") || 10),
          );
          const activeCount = processing.filter(
            (row) =>
              typeof row["leaseExpiresAt"] === "string" &&
              Date.parse(row["leaseExpiresAt"]) > now.getTime(),
          ).length;
          if (activeCount >= maxActive) {
            return Response.json({ job: null, atCapacity: true, active: activeCount });
          }
          const candidates = [
            ...queued.filter((row) => videoWorkerRetryIsDue(row["nextAttemptAt"], now.getTime())),
            ...processing.filter(
              (row) =>
                typeof row["leaseExpiresAt"] !== "string" ||
                !Number.isFinite(Date.parse(row["leaseExpiresAt"])) ||
                Date.parse(row["leaseExpiresAt"]) <= now.getTime(),
            ),
          ];
          // The monthly spend check reads every usage record of the month, so it only runs when
          // there is a title to start. An idle poll (the usual case) skips it entirely.
          if (candidates.length > 0) {
            const spend = await getModalSpendSnapshot(fs);
            if (spend.pauseNewJobs) {
              await fs
                .setDoc("videoWorkerStatus/claim", {
                  lastPollAt: new Date().toISOString(),
                  workerId,
                  outcome: "paused_spend_limit",
                  assetId: null,
                  queuedCount: null,
                  dueCount: null,
                  skipped: [],
                })
                .catch(() => undefined);
              return Response.json({
                job: null,
                paused: true,
                reason: "MONTHLY_SPEND_LIMIT",
                spend,
              });
            }
          }
          // Why each queued title was not started on this poll. Codes only, never secrets, so the
          // Zillionaire dashboard and worker logs can show the real reason instead of a frozen 0%.
          const skipped: { assetId: string; code: string }[] = [];
          const recordPoll = async (outcome: string, assetId: string | null) => {
            await fs
              .setDoc("videoWorkerStatus/claim", {
                lastPollAt: new Date().toISOString(),
                workerId,
                outcome,
                assetId,
                queuedCount: queued.length,
                dueCount: candidates.length,
                skipped: skipped.slice(0, 10),
              })
              .catch(() => undefined);
          };
          for (const row of candidates) {
            const assetId = row.__id;
            if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId)) continue;
            const jobPath = "videoTranscodeJobs/" + assetId;
            const claimToken = crypto.randomUUID().replace(/-/g, "");
            // Short first lease: the worker's first heartbeat (within ~10s) extends it to the full
            // lease. If this response never reaches the worker (timeout, crash), the job returns to
            // the queue in minutes instead of looking "stuck" for the whole lease.
            const leaseMinutes = Number(process.env["VIDEO_WORKER_LEASE_MINUTES"] ?? "10");
            const leaseExpiresAt = videoWorkerLeaseExpiry(
              now.getTime(),
              Math.min(3, Number.isFinite(leaseMinutes) ? leaseMinutes : 10),
            );
            const claimed = await fs.transact<string | boolean>(
              [jobPath],
              (docs): { result: string | boolean; writes: FirestoreWrite[] } => {
                const job = docs[0];
                if (!job || !["queued", "processing"].includes(String(job["status"])))
                  return { result: false as const, writes: [] };
                if (
                  job["status"] === "processing" &&
                  typeof job["leaseExpiresAt"] === "string" &&
                  Date.parse(job["leaseExpiresAt"]) > now.getTime()
                )
                  return { result: false, writes: [] };
                const currentAttempts = typeof job["attempts"] === "number" ? job["attempts"] : 0;
                if (job["status"] === "processing" && currentAttempts >= 6) {
                  return {
                    result: "dead" as const,
                    writes: [
                      {
                        update: {
                          name: fs.docName(jobPath),
                          fields: {
                            status: { stringValue: "failed" },
                            workerStatus: { stringValue: "failed" },
                            lastErrorCode: { stringValue: "WORKER_LEASE_EXPIRED" },
                            claimToken: { nullValue: null },
                            leaseExpiresAt: { nullValue: null },
                            updatedAt: { stringValue: now.toISOString() },
                          },
                        },
                        updateMask: {
                          fieldPaths: [
                            "status",
                            "workerStatus",
                            "lastErrorCode",
                            "claimToken",
                            "leaseExpiresAt",
                            "updatedAt",
                          ],
                        },
                      },
                    ],
                  };
                }
                return {
                  result: "claimed" as const,
                  writes: [
                    {
                      update: {
                        name: fs.docName(jobPath),
                        fields: {
                          status: { stringValue: "processing" },
                          workerStatus: { stringValue: "processing" },
                          claimToken: { stringValue: claimToken },
                          leaseExpiresAt: { stringValue: leaseExpiresAt },
                          workerId: { stringValue: workerId },
                          attempts: {
                            integerValue: String(
                              (typeof job["attempts"] === "number" ? job["attempts"] : 0) + 1,
                            ),
                          },
                          attemptSequence: {
                            integerValue: String(
                              (typeof job["attemptSequence"] === "number"
                                ? job["attemptSequence"]
                                : 0) + 1,
                            ),
                          },
                          startedAt: { stringValue: now.toISOString() },
                          updatedAt: { stringValue: now.toISOString() },
                        },
                      },
                      updateMask: {
                        fieldPaths: [
                          "status",
                          "workerStatus",
                          "claimToken",
                          "leaseExpiresAt",
                          "attempts",
                          "attemptSequence",
                          "startedAt",
                          "updatedAt",
                          "workerId",
                        ],
                      },
                    },
                  ],
                };
              },
            );
            if (claimed === "dead") {
              await markTranscodeFailed(
                fs,
                assetId,
                "WORKER_LEASE_EXPIRED",
                now.toISOString(),
              ).catch(() => undefined);
              if (
                typeof row["outputPrefix"] === "string" &&
                typeof row["outputDestinationId"] === "string" &&
                typeof row["attemptSequence"] === "number"
              ) {
                const cleanupId = "cleanup_" + assetId + "_a" + row["attemptSequence"];
                try {
                  await fs.setDoc(
                    "videoMaintenanceJobs/" + cleanupId,
                    {
                      taskType: "delete_attempt_prefix",
                      payload: {
                        assetId,
                        prefix: row["outputPrefix"],
                        destinationId: row["outputDestinationId"],
                      },
                      status: "queued",
                      attempts: 0,
                      createdAt: now.toISOString(),
                      updatedAt: now.toISOString(),
                    },
                    { mustNotExist: true },
                  );
                } catch {
                  // Existing cleanup task is already responsible for the abandoned attempt.
                }
              }
              continue;
            }
            if (claimed !== "claimed") continue;
            if (
              row["status"] === "processing" &&
              typeof row["outputPrefix"] === "string" &&
              typeof row["outputDestinationId"] === "string" &&
              typeof row["attemptSequence"] === "number"
            ) {
              const cleanupId = "cleanup_" + assetId + "_a" + row["attemptSequence"];
              try {
                await fs.setDoc(
                  "videoMaintenanceJobs/" + cleanupId,
                  {
                    taskType: "delete_attempt_prefix",
                    payload: {
                      assetId,
                      prefix: row["outputPrefix"],
                      destinationId: row["outputDestinationId"],
                    },
                    status: "queued",
                    attempts: 0,
                    createdAt: now.toISOString(),
                    updatedAt: now.toISOString(),
                  },
                  { mustNotExist: true },
                );
              } catch {
                // An earlier recovery already scheduled cleanup for this attempt.
              }
            }
            let newReservationId = "";
            try {
              const job = await fs.getDoc(jobPath);
              const asset = await fs.getDoc("contentAssets/" + assetId);
              if (isTitleRemoved(asset)) {
                // Deleted or blocked before conversion: drop the job, never revive the title.
                throw new ApiError(
                  409,
                  "TITLE_REMOVED",
                  "This video was deleted or blocked, so it will not be processed.",
                );
              }
              if (
                asset &&
                asset["status"] !== "uploaded_pending_transcode" &&
                !["deleted", "rejected", "ready", "transcode_failed"].includes(
                  String(asset["status"]),
                )
              ) {
                // A later edit (approval, pricing, curation) overwrote the processing state.
                // The job is the source of truth, so put the title back in the queue state.
                await fs.patchDoc("contentAssets/" + assetId, {
                  status: "uploaded_pending_transcode",
                  updatedAt: new Date().toISOString(),
                });
                asset["status"] = "uploaded_pending_transcode";
              }
              // Titles already live on their uploaded MP4/WebM (instant playback) stay "ready"
              // while the worker builds HLS in the background.
              const liveOnSource =
                asset?.["status"] === "ready" && asset?.["playbackProtocol"] === "progressive";
              if (
                !job ||
                !asset ||
                (asset["status"] !== "uploaded_pending_transcode" && !liveOnSource) ||
                typeof job["sourceObjectKey"] !== "string" ||
                typeof job["sourceSizeBytes"] !== "number" ||
                job["sourceSizeBytes"] <= 0
              ) {
                throw new ApiError(
                  409,
                  "TRANSCODE_SOURCE_INVALID",
                  "The queued source asset is not ready for processing.",
                );
              }
              if (typeof job["outputReservationId"] === "string") {
                await releaseStorageReservation(fs, job["outputReservationId"]);
              }
              const sourceConfig = await loadSourceStorageConfiguration(fs, asset);
              let sourceTarget: { signedUrl: string; expiresInSeconds: number };
              try {
                sourceTarget = await createStorageDownloadTarget(
                  sourceConfig,
                  job["sourceObjectKey"],
                  3600,
                );
              } catch (sourceError) {
                // A repeat upload of a video already in the File Box has its own copy
                // removed to save space. Process it from the stored original instead.
                const originalId =
                  typeof asset["duplicateOfAssetId"] === "string"
                    ? asset["duplicateOfAssetId"]
                    : "";
                if (
                  !(sourceError instanceof ApiError) ||
                  sourceError.code !== "SOURCE_FILE_MISSING" ||
                  !originalId ||
                  originalId === assetId
                )
                  throw sourceError;
                const original = await fs.getDoc("contentAssets/" + originalId);
                const originalKey =
                  original &&
                  (typeof original["sourceObjectKey"] === "string"
                    ? original["sourceObjectKey"]
                    : typeof original["sourcePath"] === "string"
                      ? original["sourcePath"]
                      : "");
                if (!original || !originalKey) throw sourceError;
                sourceTarget = await createStorageDownloadTarget(
                  await loadSourceStorageConfiguration(fs, original),
                  originalKey,
                  3600,
                );
                await fs.patchDoc(jobPath, {
                  sourceReadFromAssetId: originalId,
                  updatedAt: new Date().toISOString(),
                });
              }
              const profile =
                job["transcodeProfile"] === "economy" || job["transcodeProfile"] === "high"
                  ? job["transcodeProfile"]
                  : "standard";
              const reservationFactor =
                profile === "economy" ? 2.0 : profile === "high" ? 3.5 : 2.5;
              const reservedBytes = estimateReservedBytes(
                job["sourceSizeBytes"],
                reservationFactor,
              );
              const outputReservationId = "hls-" + assetId.slice(0, 50) + "-" + claimToken;
              newReservationId = outputReservationId;
              const outputReservation = await reserveStorageDestination(fs, {
                purpose: "hls_streaming",
                incomingBytes: reservedBytes,
                reservationId: outputReservationId,
                ttlMs: 24 * 60 * 60_000,
                assetId,
              });
              const rawDestination = await fs.getDoc(
                "storageDestinations/" + outputReservation.destinationId,
              );
              if (!rawDestination)
                throw new ApiError(
                  503,
                  "HLS_DESTINATION_MISSING",
                  "The HLS storage destination is unavailable.",
                );
              const metadata = validateStorageDestinationMetadata({
                ...rawDestination,
                destinationId: outputReservation.destinationId,
              });
              const outputConfig = resolveStorageDestinationConfiguration(metadata);
              if (outputConfig.configurationStatus !== "configured")
                throw new ApiError(
                  503,
                  "HLS_DESTINATION_MISCONFIGURED",
                  "The HLS destination is not configured.",
                );
              const attemptNumber =
                typeof job["attemptSequence"] === "number" ? job["attemptSequence"] : 1;
              const outputPrefix = "hls/" + assetId + "/a" + attemptNumber;
              await fs.patchDoc(jobPath, {
                outputDestinationId: outputReservation.destinationId,
                outputPrefix,
                outputReservationId,
                outputReservedBytes: reservedBytes,
                attemptNumber,
                sourceDownloadExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
                lastErrorCode: null,
                updatedAt: new Date().toISOString(),
              });
              await recordPoll("claimed", assetId);
              return Response.json({
                job: {
                  assetId,
                  claimToken,
                  leaseExpiresAt,
                  workerId,
                  profile,
                  attemptNumber,
                  sourceSha256:
                    typeof job["sourceSha256"] === "string" ? job["sourceSha256"] : null,
                  hlsEncryption: flags.hlsEncryption,
                  sourceDownloadUrl: sourceTarget.signedUrl,
                  sourceFilename: job["sourceFilename"],
                  sourceSizeBytes: job["sourceSizeBytes"],
                  outputDestinationId: outputReservation.destinationId,
                  outputPrefix,
                  outputReservedBytes: reservedBytes,
                },
              });
            } catch (error) {
              if (newReservationId)
                await releaseStorageReservation(fs, newReservationId).catch(() => undefined);
              const code = error instanceof ApiError ? error.code : "WORKER_CLAIM_FAILED";
              const permanent = error instanceof ApiError && error.status < 500;
              const failedAt = new Date().toISOString();
              console.warn(
                "[worker-claim] Could not start job",
                assetId,
                code,
                String(error).slice(0, 200),
              );
              skipped.push({ assetId, code });
              // Streaming storage problems apply to every queued title, not just this one. Stop
              // here so the poll answers quickly instead of timing out the worker's request.
              const sharedStorageProblem = STORAGE_WIDE_CODES.has(code);
              if (permanent && !sharedStorageProblem) {
                // A broken job must never block every job queued behind it.
                await fs
                  .patchDoc(jobPath, {
                    status: "failed",
                    workerStatus: "failed",
                    claimToken: null,
                    leaseExpiresAt: null,
                    lastErrorCode: code,
                    lastErrorDetail: error instanceof Error ? error.message.slice(0, 240) : null,
                    updatedAt: failedAt,
                  })
                  .catch(() => undefined);
                if (code !== "TITLE_REMOVED")
                  await markTranscodeFailed(fs, assetId, code, failedAt).catch(() => undefined);
              } else {
                await fs
                  .patchDoc(jobPath, {
                    status: "queued",
                    workerStatus: "waiting_for_storage",
                    claimToken: null,
                    leaseExpiresAt: null,
                    lastErrorCode: code,
                    lastErrorDetail: error instanceof Error ? error.message.slice(0, 240) : null,
                    nextAttemptAt: new Date(Date.now() + 2 * 60_000).toISOString(),
                    updatedAt: failedAt,
                  })
                  .catch(() => undefined);
              }
              if (sharedStorageProblem) break;
              continue;
            }
          }
          await recordPoll(skipped.length ? "start_failed" : "idle", null);
          return Response.json({
            job: null,
            queued: queued.length,
            due: candidates.length,
            skipped,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
