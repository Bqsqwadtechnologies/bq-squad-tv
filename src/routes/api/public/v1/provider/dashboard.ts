import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { errorBody, parseBody } from "@/lib/server/api";
import { writeAuditLog } from "@/lib/server/audit";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { requireApprovedProvider } from "@/lib/server/access";
import { ensurePublicId } from "@/lib/server/universal-ids";

export const Route = createFileRoute("/api/public/v1/provider/dashboard")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { fs, providerId, user } = await requireApprovedProvider(request);

          // Ensure provider public ID (BQ-C-xxxxxxxxxx)
          const publicId = await ensurePublicId(fs, providerId, "provider");

          // Fetch provider document and assigned channels
          const [providerDoc, credentialDoc, providerChannels, platformChannels] =
            await Promise.all([
              fs.getDoc(`providers/${providerId}`),
              fs.getDoc(`providerCredentials/${providerId}`).catch(() => null),
              fs.query(`channels`, {
                filters: [{ field: "providerId", op: "EQUAL", value: providerId }],
                limit: 100,
              }),
              user.email
                ? fs.query(`channels`, {
                    filters: [{ field: "partnerEmail", op: "EQUAL", value: user.email }],
                    limit: 100,
                  })
                : Promise.resolve([]),
            ]);

          // Combine channels and deduplicate
          const channelMap = new Map<string, any>();
          for (const ch of [...providerChannels, ...platformChannels]) {
            const id = ch["channelId"] || ch.__id || ch["id"];
            if (typeof id === "string" && id) channelMap.set(id, ch);
          }
          const allAssignedChannels = Array.from(channelMap.values());

          const activeChannels = allAssignedChannels.filter(
            (c) => c["status"] === "ACTIVE" || c["published"] === true,
          ).length;

          const settlementCurrency = String(providerDoc?.["settlementCurrency"] || "NGN");

          const totalWatchMinutes = allAssignedChannels.reduce(
            (sum, c) => sum + Number(c["totalWatchMinutes"] || 0),
            0,
          );
          const estimatedEarningsMinor = Number(providerDoc?.["pendingPayoutsMinor"] || 0);

          // Rule N25: Truthful stream monitors derived only from actual assigned channels
          const streamMonitors = allAssignedChannels.map((ch: any) => {
            const healthStatus = ["Healthy", "Degraded", "Down"].includes(String(ch.healthStatus))
              ? String(ch.healthStatus)
              : "Unknown";
            const numberOrNull = (value: unknown) =>
              typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
            return {
              id: ch.channelId || ch.id || ch.__id,
              channelName: ch.title || "Assigned Channel",
              status: healthStatus,
              bitrateMbps: numberOrNull(ch.bitrateMbps),
              fps: numberOrNull(ch.fps),
              latencySec: numberOrNull(ch.latencySec),
              resolution: typeof ch.resolution === "string" ? ch.resolution : null,
              previewUrl: typeof ch.logoUrl === "string" ? ch.logoUrl : null,
            };
          });

          return Response.json({
            provider: {
              id: providerId,
              publicId,
              name: providerDoc?.["name"] || providerDoc?.["companyName"] || "Channel Partner",
              settlementCurrency,
            },
            credentials: credentialDoc
              ? {
                  keyPrefix:
                    typeof credentialDoc["keyPrefix"] === "string"
                      ? credentialDoc["keyPrefix"]
                      : null,
                  rotatedAt:
                    typeof credentialDoc["rotatedAt"] === "string"
                      ? credentialDoc["rotatedAt"]
                      : null,
                }
              : null,
            metrics: {
              channelsCount: allAssignedChannels.length,
              connectedChannels: allAssignedChannels.filter(
                (c) => c["connectionStatus"] === "connected",
              ).length,
              activeChannels,
              activeIngestStreams: allAssignedChannels.filter((c) => c["isLive"] === true).length,
              // Truthful metrics: no fake 99.98% or hardcoded 14.8 Gbps
              totalWatchMinutes,
              totalWatchHours: Math.round((totalWatchMinutes / 60) * 10) / 10,
              estimatedEarningsMinor,
              pendingPaymentsMinor: Number(providerDoc?.["pendingPayoutsMinor"] || 0),
              completedPaymentsMinor: Number(providerDoc?.["completedPayoutsMinor"] || 0),
              currency: settlementCurrency,
              isEstimate: true,
              periodTag: "Open Period",
              streamMonitors,
            },
          });
        } catch (err: unknown) {
          return errorBody(err);
        }
      },
      // Issues a new provider API key. Only a SHA-256 hash is stored; the key is shown once.
      // Issuing a new key replaces (invalidates) the previous one.
      POST: async ({ request }) => {
        try {
          const { fs, providerId, user } = await requireApprovedProvider(request);
          await parseBody(request, rotateSchema);
          await enforceRateLimit(fs, "provider-key-rotate:" + providerId, {
            limit: 5,
            windowMs: 3_600_000,
          });
          const bytes = crypto.getRandomValues(new Uint8Array(32));
          const secret = btoa(String.fromCharCode(...bytes))
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/, "");
          const apiKey = `bq_prv_live_${secret}`;
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey));
          const keyHash = Array.from(new Uint8Array(digest), (b) =>
            b.toString(16).padStart(2, "0"),
          ).join("");
          const rotatedAt = new Date().toISOString();
          const keyPrefix = apiKey.slice(0, 16);
          await fs.setDoc(`providerCredentials/${providerId}`, {
            providerId,
            keyHash,
            keyPrefix,
            rotatedAt,
            rotatedBy: user.uid,
            status: "active",
          });
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "provider.credentials_rotated",
            targetType: "provider",
            targetId: providerId,
            reason: "Provider rotated API credentials from the provider console.",
            metadata: { keyPrefix },
          });
          return Response.json(
            { apiKey, keyPrefix, rotatedAt },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (err: unknown) {
          return errorBody(err);
        }
      },
    },
  },
});

const rotateSchema = z.object({ action: z.literal("rotate_credentials") }).strict();
