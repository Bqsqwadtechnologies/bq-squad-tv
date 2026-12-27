import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";

function isActiveSession(s: Record<string, unknown>): boolean {
  const status = String(s["status"] ?? "").toUpperCase();
  return s["active"] === true || status === "ACTIVE";
}

/**
 * Delivery numbers measured from the platform's own playback sessions. Bandwidth, bitrate,
 * rebuffering and CDN regions are not reported by the video host yet, so they come back as
 * null / empty instead of made-up figures.
 */
export const Route = createFileRoute("/api/public/v1/zillionaire/delivery/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "delivery");

          const started = Date.now();
          const sessions = await fs.query("sessions", { limit: 2000 }).catch(() => null);
          const latencyMs = Date.now() - started;
          const active = (sessions ?? []).filter(isActiveSession);

          const bitrates = active
            .map((s) => s["bitrateKbps"])
            .filter((v): v is number => typeof v === "number" && v > 0);
          const averageBitrateMbps =
            bitrates.length > 0
              ? Math.round((bitrates.reduce((a, b) => a + b, 0) / bitrates.length / 1000) * 10) / 10
              : null;

          const variants: Record<string, number> = {};
          for (const s of active) {
            const v = typeof s["rendition"] === "string" ? s["rendition"] : null;
            if (v) variants[v] = (variants[v] ?? 0) + 1;
          }

          return Response.json(
            {
              health: sessions === null ? "UNKNOWN" : "HEALTHY",
              measuredAt: new Date().toISOString(),
              databaseLatencyMs: sessions === null ? null : latencyMs,
              activeStreams: active.length,
              averageBitrateMbps,
              egressBandwidthGbps: null,
              rebufferingRatioPercent: null,
              hlsVariantDistribution: variants,
              edgeReplicas: [],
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
