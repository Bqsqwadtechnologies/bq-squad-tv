import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { runHealthChecks } from "@/lib/server/ops-health";

export const Route = createFileRoute("/api/public/v1/zillionaire/operations/live")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "system");

          const [sessions, health] = await Promise.all([
            fs
              .queryAll("sessions", { filters: [{ field: "active", op: "EQUAL", value: true }] })
              .then((r) => r.rows),
            runHealthChecks(fs),
          ]);
          const active = sessions.filter(
            (s: Record<string, unknown>) =>
              s["active"] === true || String(s["status"] ?? "").toUpperCase() === "ACTIVE",
          );

          const liveViewersByChannel: Record<string, number> = {};
          for (const s of active) {
            const ch = (s["channelId"] as string) ?? "vod";
            liveViewersByChannel[ch] = (liveViewersByChannel[ch] ?? 0) + 1;
          }

          return Response.json({
            totalActiveViewers: active.length,
            viewersByChannel: liveViewersByChannel,
            // Videos waiting for the processing worker (from the job queue).
            waitingRoomQueueLength: health.queue.queued,
            processingQueue: health.queue,
            storageHealth: health.storage,
            transcodeWorkersActive: health.workers.active,
            workerLastHeartbeatAt: health.workers.lastHeartbeatAt,
            checks: health.checks,
            timestamp: new Date().toISOString(),
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
