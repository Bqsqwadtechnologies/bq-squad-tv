import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import {
  resolveStorageDestinationConfiguration,
  validateStorageDestinationMetadata,
  type StorageDestinationConfiguration,
} from "@/lib/server/storage/registry";
import {
  discoverStorageDestinations,
  storageMetadataFromDiscovery,
} from "@/lib/server/storage/discovery";
import {
  browserUploadOrigins,
  ensureBrowserUploadCors,
  type BrowserCorsResult,
} from "@/lib/server/storage/providers";

export type B2CorsBucketResult = {
  secretPrefix: string;
  bucketName: string | null;
  destinationId: string | null;
  ok: boolean;
  outcome: "already_allowed" | "rule_added" | "failed";
  reason: string | null;
};

/** Plain-language explanation of why a bucket's upload rule could not be set. */
export function explainCorsFailure(result: BrowserCorsResult): string {
  const code = (result.detail ?? "").toLowerCase();
  if (result.detail === "rule_not_applied")
    return "Backblaze accepted the change but the rule did not show up afterwards. Try again in a minute.";
  if (result.status === 401 || result.status === 403 || code.includes("accessdenied"))
    return "This key isn't allowed to change bucket settings. Give the Application Key the writeBuckets permission, or add the CORS rule in the Backblaze console.";
  if (code.includes("invalidaccesskeyid") || code.includes("signaturedoesnotmatch"))
    return "Backblaze rejected the key. Check the KEY_ID and APP_KEY secrets are an Application Key pair.";
  if (result.status === 404 || code.includes("nosuchbucket"))
    return "Backblaze couldn't find this bucket with this key.";
  if (result.step === "error") return "Backblaze could not be reached. Try again shortly.";
  return "Backblaze refused the change" + (result.status ? " (HTTP " + result.status + ")." : ".");
}

function b2Prefixes(env: Record<string, string | undefined>): string[] {
  return [
    ...new Set(
      Object.keys(env)
        .filter((name) => /^STORAGE_B2_(?:NN)?\d{2}_KEY_ID$/.test(name))
        .map((name) => name.slice(0, -"_KEY_ID".length)),
    ),
  ].sort();
}

export const Route = createFileRoute("/api/public/v1/zillionaire/storage/b2-cors")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const access = await requireZillionaireModule(fs, user, "system");
          if (!access.isZillionaireOwner)
            throw new ApiError(
              403,
              "OWNER_ONLY",
              "Only the protected platform owner can change storage upload rules.",
            );

          const env = process.env;
          const origins = browserUploadOrigins(request);
          const targets = new Map<
            string,
            { config: StorageDestinationConfiguration; destinationId: string | null }
          >();

          // Registered Backblaze destinations first.
          const rows = await fs.query("storageDestinations", { limit: 500 });
          for (const row of rows) {
            const { __id, ...raw } = row;
            if (raw["providerType"] !== "backblaze_b2") continue;
            try {
              const metadata = validateStorageDestinationMetadata({ ...raw, destinationId: __id });
              const config = resolveStorageDestinationConfiguration(metadata, env);
              if (!targets.has(metadata.secretPrefix))
                targets.set(metadata.secretPrefix, { config, destinationId: __id });
            } catch {
              // Invalid records are reported below as unconfigured prefixes.
            }
          }
          // Then any configured bucket not registered yet.
          const discovery = await discoverStorageDestinations(env);
          for (const item of discovery.destinations) {
            if (item.providerType !== "backblaze_b2" || targets.has(item.secretPrefix)) continue;
            try {
              const metadata = validateStorageDestinationMetadata(
                storageMetadataFromDiscovery(item),
              );
              targets.set(item.secretPrefix, {
                config: resolveStorageDestinationConfiguration(metadata, env),
                destinationId: null,
              });
            } catch {
              // Reported below.
            }
          }

          const results: B2CorsBucketResult[] = [];
          for (const prefix of b2Prefixes(env)) {
            const target = targets.get(prefix);
            if (!target || target.config.configurationStatus !== "configured") {
              results.push({
                secretPrefix: prefix,
                bucketName: target?.config.metadata.bucketName ?? null,
                destinationId: target?.destinationId ?? null,
                ok: false,
                outcome: "failed",
                reason:
                  target?.config.configurationStatus === "disabled"
                    ? "This storage location is turned off in the registry."
                    : target?.config.configurationStatus === "misconfigured"
                      ? "Some of the " + prefix + "_* secrets are missing."
                      : "Backblaze rejected this key or its bucket couldn't be found. Check all four " +
                        prefix +
                        "_* secrets (KEY_ID, APP_KEY, BUCKET_ID, ENDPOINT).",
              });
              continue;
            }
            const cors = await ensureBrowserUploadCors(target.config, origins);
            results.push({
              secretPrefix: prefix,
              bucketName: target.config.metadata.bucketName,
              destinationId: target.destinationId,
              ok: cors.ok,
              outcome: cors.ok
                ? cors.step === "rule_added"
                  ? "rule_added"
                  : "already_allowed"
                : "failed",
              reason: cors.ok ? null : explainCorsFailure(cors),
            });
          }

          const failed = results.filter((item) => !item.ok);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "storage.b2_cors_applied",
            targetType: "storageDestinationPool",
            targetId: "backblaze_b2",
            reason: "Apply browser upload CORS rules to Backblaze buckets",
            metadata: {
              total: results.length,
              failedCount: failed.length,
              failedPrefixes: failed.map((item) => item.secretPrefix),
              origins,
            },
          }).catch(() => undefined);

          return Response.json(
            {
              origins,
              total: results.length,
              okCount: results.length - failed.length,
              failedCount: failed.length,
              results,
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
