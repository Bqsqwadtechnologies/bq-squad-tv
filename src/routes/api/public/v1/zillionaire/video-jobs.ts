import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";

export const Route = createFileRoute("/api/public/v1/zillionaire/video-jobs")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "content");
          const jobs = await fs.query("videoTranscodeJobs", {
            orderByField: "createdAt",
            descending: true,
            limit: 50,
          });
          const rows = await Promise.all(
            jobs.map(async (job) => {
              const asset = await fs.getDoc("contentAssets/" + job.__id);
              return {
                assetId: job.__id,
                title: typeof asset?.["title"] === "string" ? asset["title"] : "Untitled",
                posterUrl: typeof asset?.["posterUrl"] === "string" ? asset["posterUrl"] : null,
                approvalStatus: asset?.["approvalStatus"] ?? null,
                scheduledPublishAt:
                  typeof asset?.["scheduledPublishAt"] === "string"
                    ? asset["scheduledPublishAt"]
                    : null,
                assetStatus: asset?.["status"] ?? null,
                contentStatus: asset?.["contentStatus"] ?? null,
                status: job["status"] ?? "unknown",
                stage: job["stage"] ?? null,
                progress:
                  typeof job["overallProgress"] === "number"
                    ? job["overallProgress"]
                    : typeof job["progress"] === "number"
                      ? job["progress"]
                      : 0,
                workerStatus: job["workerStatus"] ?? null,
                nextAttemptAt: job["nextAttemptAt"] ?? null,
                attempts: typeof job["attempts"] === "number" ? job["attempts"] : 0,
                workerId: job["workerId"] ?? null,
                lastHeartbeatAt: job["lastHeartbeatAt"] ?? null,
                lastErrorCode: job["lastErrorCode"] ?? null,
                lastErrorDetail: job["lastErrorDetail"] ?? null,
                profile: job["transcodeProfile"] ?? "standard",
                outputResolutions: job["outputResolutions"] ?? [],
                outputBytes: job["outputBytes"] ?? null,
                modalEstimatedCostUsd: job["modalEstimatedCostUsd"] ?? null,
                createdAt: job["createdAt"] ?? null,
                updatedAt: job["updatedAt"] ?? null,
              };
            }),
          );
          const queued = rows.filter((row) => row.status === "queued");
          const queuePositions = new Map(queued.map((row, index) => [row.assetId, index + 1]));
          const workerDoc = await fs.getDoc("videoWorkerStatus/claim").catch(() => null);
          const worker = workerDoc
            ? {
                lastPollAt: workerDoc["lastPollAt"] ?? null,
                outcome: workerDoc["outcome"] ?? null,
                skipped: Array.isArray(workerDoc["skipped"]) ? workerDoc["skipped"] : [],
              }
            : null;
          const payload = {
            worker,
            jobs: rows.map((row) => ({
              ...row,
              queuePosition: queuePositions.get(row.assetId) ?? null,
            })),
          };
          const bytes = new TextEncoder().encode(JSON.stringify(payload));
          const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
          const etag =
            '"' + Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("") + '"';
          const headers = {
            "cache-control": "private, no-store",
            "x-robots-tag": "noindex, nofollow, noarchive",
            etag: etag,
          };
          if (request.headers.get("if-none-match") === etag)
            return new Response(null, { status: 304, headers });
          return Response.json(payload, { headers });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
