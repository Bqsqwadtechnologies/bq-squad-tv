import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { playbackRecordFromDoc, summariseDelivery } from "@/lib/server/playback-stats";

function isActiveSession(s: Record<string, unknown>): boolean {
  const status = String(s["status"] ?? "").toUpperCase();
  return s["active"] === true || status === "ACTIVE";
}

const WINDOW_HOURS = 24;

/**
 * Delivery numbers for the last 24 hours, measured by the players (start time, buffering,
 * errors, data delivered, picture quality, viewer locations) plus live sessions. When no
 * player has reported yet the values are null and the page says "Not measured".
 */
export const Route = createFileRoute("/api/public/v1/zillionaire/delivery/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "delivery");

          const sinceIso = new Date(Date.now() - WINDOW_HOURS * 3_600_000).toISOString();
          const started = Date.now();
          const [sessions, stats] = await Promise.all([
            fs
              .queryAll("sessions", { filters: [{ field: "active", op: "EQUAL", value: true }] })
              .then((r) => r.rows)
              .catch(() => null),
            fs
              .queryAll("playbackStats", {
                filters: [{ field: "createdAt", op: "GREATER_THAN_OR_EQUAL", value: sinceIso }],
                maxDocs: 50_000,
              })
              .catch(() => null),
          ]);
          const latencyMs = Date.now() - started;
          const active = (sessions ?? []).filter(isActiveSession);
          const summary = summariseDelivery(
            (stats?.rows ?? []).map(playbackRecordFromDoc),
            WINDOW_HOURS * 3600,
          );

          return Response.json(
            {
              health: sessions === null ? "UNKNOWN" : "HEALTHY",
              measuredAt: new Date().toISOString(),
              windowHours: WINDOW_HOURS,
              databaseLatencyMs: sessions === null ? null : latencyMs,
              activeStreams: active.length,
              playbackSessions: summary.sessions,
              averageStartupMs: summary.averageStartupMs,
              averageBitrateMbps: summary.averageBitrateMbps,
              egressBandwidthMbps: summary.averageEgressMbps,
              deliveredGb: summary.deliveredGb,
              rebufferingRatioPercent: summary.rebufferingRatioPercent,
              playbackErrorRatePercent: summary.errorRatePercent,
              hlsVariantDistribution: summary.renditions,
              viewerLocations: summary.viewerLocations,
              complete: stats?.complete ?? false,
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
