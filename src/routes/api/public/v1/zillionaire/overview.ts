import { isRealProducer } from "@/lib/server/platform-page";
import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";

export const Route = createFileRoute("/api/public/v1/zillionaire/overview")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const access = await requireZillionaireModule(fs, user, "overview");

          // Aggregate needs-attention queue, system health, and recent activity
          const dbStarted = Date.now();
          const [
            payouts,
            reports,
            channels,
            videoAssets,
            payments,
            providers,
            producers,
            auditLogs,
          ] = await Promise.all([
            fs
              .queryAll("payouts")
              .then((r) => r.rows)
              .catch(() => []),
            fs
              .queryAll("contentReports")
              .then((r) => r.rows)
              .catch(() => []),
            fs
              .queryAll("channels")
              .then((r) => r.rows)
              .catch(() => []),
            fs
              .queryAll("videoAssets")
              .then((r) => r.rows)
              .catch(() => []),
            fs
              .queryAll("payments")
              .then((r) => r.rows)
              .catch(() => []),
            fs
              .queryAll("providerAllowlist")
              .then((r) => r.rows)
              .catch(() => []),
            fs
              .queryAll("producers")
              .then((r) => r.rows.filter(isRealProducer))
              .catch(() => []),
            fs
              .query("auditLog", { limit: 10, orderByField: "createdAt", descending: true })
              .catch(() => []),
          ]);
          const dbLatencyMs = Date.now() - dbStarted;
          const [dbProbe, storageDestinations] = await Promise.all([
            fs
              .query("platformSettings", { limit: 1 })
              .then(() => true)
              .catch(() => false),
            fs.query("storageDestinations", { limit: 50 }).catch(() => null),
          ]);

          let pendingPayoutsCount = 0;
          let pendingPayoutsTotalMinor = 0;
          for (const p of payouts) {
            const status = String(p["status"] || "").toLowerCase();
            if (status === "pending" || status === "submitted" || status === "requested") {
              pendingPayoutsCount++;
              pendingPayoutsTotalMinor += Number(p["amountMinor"] || p["netAmountMinor"] || 0);
            }
          }

          let pendingReportsCount = 0;
          for (const r of reports) {
            const status = String(r["status"] || "").toLowerCase();
            if (status === "open" || status === "pending") {
              pendingReportsCount++;
            }
          }

          let pendingChannelsCount = 0;
          for (const c of channels) {
            const status = String(c["status"] || "").toLowerCase();
            const verification = String(c["verificationStatus"] || "").toLowerCase();
            if (status === "pending" || verification === "pending") {
              pendingChannelsCount++;
            }
          }

          let failedUploadsCount = 0;
          for (const v of videoAssets) {
            const status = String(v["status"] || "").toLowerCase();
            const transcode = String(v["transcodeStatus"] || "").toLowerCase();
            if (status === "failed" || transcode === "failed") {
              failedUploadsCount++;
            }
          }

          let failedPaymentsCount = 0;
          for (const pay of payments) {
            const status = String(pay["status"] || "").toLowerCase();
            if (status === "failed" || status === "abandoned") {
              failedPaymentsCount++;
            }
          }

          let pendingProvidersCount = 0;
          for (const prov of providers) {
            const status = String(prov["status"] || "").toLowerCase();
            if (status === "pending" || status === "unverified") {
              pendingProvidersCount++;
            }
          }

          let pendingProducersCount = 0;
          for (const prod of producers) {
            const status = String(prod["verificationStatus"] || "").toLowerCase();
            if (status === "pending" || (!prod["verified"] && prod["hasEvidence"])) {
              pendingProducersCount++;
            }
          }

          const attention = {
            pendingPayouts: {
              count: pendingPayoutsCount,
              totalMinor: pendingPayoutsTotalMinor,
            },
            pendingReports: {
              count: pendingReportsCount,
            },
            pendingChannels: {
              count: pendingChannelsCount,
            },
            failedUploads: {
              count: failedUploadsCount,
            },
            failedPayments: {
              count: failedPaymentsCount,
            },
            providerRequests: {
              count: pendingProvidersCount,
            },
            producerVerifications: {
              count: pendingProducersCount,
            },
          };

          // Real checks only. Latency is shown only where it was actually measured.
          const storageStates = (storageDestinations ?? []).map((d) =>
            String(d["healthStatus"] || "unknown").toLowerCase(),
          );
          const storageHealthy = storageStates.filter((st) => st === "healthy").length;
          const storageBad = storageStates.filter(
            (st) => st !== "healthy" && st !== "unknown",
          ).length;
          const paystackConfigured = Boolean(process.env["PAYSTACK_SECRET_KEY"]);
          const systemHealth: Array<{
            id: string;
            name: string;
            status: "healthy" | "warning" | "error" | "unknown";
            latencyMs: number | null;
            detail: string;
          }> = [
            {
              id: "database",
              name: "Database",
              status: dbProbe ? "healthy" : "error",
              latencyMs: dbProbe ? dbLatencyMs : null,
              detail: dbProbe ? "Reads working" : "Reads failing",
            },
            {
              id: "storage",
              name: "Storage pool",
              status:
                storageDestinations === null
                  ? "unknown"
                  : storageStates.length === 0
                    ? "warning"
                    : storageHealthy === 0
                      ? "error"
                      : storageBad > 0
                        ? "warning"
                        : "healthy",
              latencyMs: null,
              detail:
                storageDestinations === null
                  ? "Could not read storage list"
                  : storageStates.length === 0
                    ? "No storage destinations added"
                    : `${storageHealthy} of ${storageStates.length} destinations healthy`,
            },
            {
              id: "payments",
              name: "Paystack",
              status: paystackConfigured
                ? failedPaymentsCount > 0
                  ? "warning"
                  : "healthy"
                : "error",
              latencyMs: null,
              detail: !paystackConfigured
                ? "Secret key not set"
                : failedPaymentsCount > 0
                  ? `${failedPaymentsCount} failed payments`
                  : "Key set, no recent failures",
            },
            {
              id: "transcode",
              name: "Video processing",
              status: failedUploadsCount > 0 ? "warning" : "healthy",
              latencyMs: null,
              detail:
                failedUploadsCount > 0
                  ? `${failedUploadsCount} failed uploads`
                  : "No failed uploads",
            },
          ];

          const recentActivity = auditLogs.map((log) => ({
            id: String(log.__id || `${log["action"] ?? "event"}_${log["createdAt"] ?? ""}`),
            action: String(log["action"] || "audit_event"),
            targetType: String(log["targetType"] || "system"),
            targetId: String(log["targetId"] || ""),
            actorUid: String(log["actorUid"] || "system"),
            reason: String(log["reason"] || ""),
            timestamp:
              typeof log["createdAt"] === "string" ? log["createdAt"] : new Date().toISOString(),
          }));

          return Response.json({
            ...(access.isZillionaireOwner ? { controlCentre: "ZILLIONAIRE" } : {}),
            owner: access.isZillionaireOwner,
            emailVerified: access.emailVerified,
            producerPlanActive: access.producerPlanActive,
            modules: access.adminModules,
            attention,
            systemHealth,
            recentActivity,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
