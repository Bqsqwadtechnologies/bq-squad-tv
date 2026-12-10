import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { requireVideoWorker } from "@/lib/server/video-worker-auth";
import { listRecentUploadDiagnostics } from "@/lib/server/storage/upload-diagnostics";
import { runUploadStorageCheck } from "@/lib/server/storage/upload-storage-check";

// Signed (worker-only) end-to-end upload pipeline report, used by the
// "Upload diagnose" GitHub workflow. Returns only safe facts: host names,
// status codes, byte counts and record states. No links, keys or paths.
export const Route = createFileRoute("/api/public/v1/worker/diagnostics/uploads")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const fs = await Firestore.create();
          await requireVideoWorker(request, fs);
          const storageCheck = await runUploadStorageCheck(fs, "https://tv.bqsqwad.com").catch(
            (error: unknown) => [{ error: String(error).slice(0, 160) }],
          );
          const events = await listRecentUploadDiagnostics(fs, 40).catch(() => []);
          const assets = await fs
            .query("contentAssets", { orderByField: "createdAt", descending: true, limit: 15 })
            .catch(() => []);
          const jobs = await fs
            .query("videoTranscodeJobs", { orderByField: "createdAt", descending: true, limit: 15 })
            .catch(() => []);
          const claim = await fs.getDoc("videoWorkerStatus/claim").catch(() => null);
          return Response.json({
            storageCheck,
            recentUploadEvents: events,
            recentAssets: assets.map((asset) => ({
              assetId: asset.__id,
              status: asset["status"] ?? null,
              contentStatus: asset["contentStatus"] ?? null,
              approvalStatus: asset["approvalStatus"] ?? null,
              sourceDestinationId: asset["sourceDestinationId"] ?? null,
              declaredSizeBytes: asset["declaredSizeBytes"] ?? null,
              createdAt: asset["createdAt"] ?? null,
              uploadExpiresAt: asset["uploadExpiresAt"] ?? null,
              scheduledPublishAt: asset["scheduledPublishAt"] ?? null,
            })),
            recentJobs: jobs.map((job) => ({
              assetId: job.__id,
              status: job["status"] ?? null,
              stage: job["stage"] ?? null,
              attempts: job["attempts"] ?? null,
              lastErrorCode: job["lastErrorCode"] ?? null,
              createdAt: job["createdAt"] ?? null,
              updatedAt: job["updatedAt"] ?? null,
            })),
            workerClaim: claim,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
