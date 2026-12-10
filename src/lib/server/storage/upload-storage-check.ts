import type { Firestore } from "../firebase-admin";
import { createStorageProviderAdapter, ensureBrowserUploadCors } from "./providers";
import {
  validateStorageDestinationMetadata,
  resolveStorageDestinationConfiguration,
} from "./registry";
import type { StorageDestinationConfiguration } from "./registry";
import { createStorageUploadTarget, loadSourceStorageConfiguration } from "./transfers";
import { recordUploadDiagnostic, safeStorageHost } from "./upload-diagnostics";

/**
 * Live upload check: for the primary bucket and every active storage-pool
 * location, does what a phone's browser does (asks permission from this
 * website, then sends a tiny test file) and reports each step. Only host
 * names, status codes and yes/no answers are returned. The test file is
 * deleted afterwards.
 */
export type StorageCheckResult = {
  destinationId: string;
  label: string;
  providerType: string;
  storageHost: string | null;
  configured: boolean;
  cors: { ok: boolean; step: string; status?: number; detail?: string };
  browserPreflight: { status: number | null; allowsWebsite: boolean };
  testUpload: { status: number | null; ok: boolean; allowsWebsite: boolean; errorCode?: string };
  verdict: "ok" | "browser_blocked" | "upload_rejected" | "not_configured" | "error";
  advice: string;
};

function errorCodeOf(text: string): string | undefined {
  return (
    text.match(/<Code>([^<]{1,60})<\/Code>/)?.[1] ??
    text.match(/"(?:error|code)"\s*:\s*"([A-Za-z0-9_ .-]{1,60})"/)?.[1]
  );
}

async function checkOne(
  fs: Firestore,
  destinationId: string,
  configuration: StorageDestinationConfiguration,
  origin: string,
): Promise<StorageCheckResult> {
  const base = {
    destinationId,
    label: configuration.metadata.accountAlias,
    providerType: configuration.metadata.providerType,
    storageHost: safeStorageHost(
      configuration.credentials?.endpoint ?? configuration.credentials?.url ?? null,
    ),
  };
  if (configuration.configurationStatus !== "configured") {
    return {
      ...base,
      configured: false,
      cors: { ok: false, step: "not_configured" },
      browserPreflight: { status: null, allowsWebsite: false },
      testUpload: { status: null, ok: false, allowsWebsite: false },
      verdict: "not_configured",
      advice: "This storage location is missing settings, so uploads skip it.",
    };
  }
  const cors = await ensureBrowserUploadCors(configuration, [origin]);
  const key = `diagnostics/upload-check/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.txt`;
  let preflightStatus: number | null = null;
  let preflightAllows = false;
  let putStatus: number | null = null;
  let putAllows = false;
  let putOk = false;
  let errorCode: string | undefined;
  let host = base.storageHost;
  try {
    const target = await createStorageUploadTarget(configuration, key, 300);
    host = safeStorageHost(target.signedUrl) ?? host;
    try {
      const preflight = await fetch(target.signedUrl, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "PUT",
          "access-control-request-headers": "content-type",
        },
      });
      preflightStatus = preflight.status;
      const allowed = preflight.headers.get("access-control-allow-origin") ?? "";
      preflightAllows = preflight.ok && (allowed === "*" || allowed === origin);
      await preflight.body?.cancel().catch(() => undefined);
    } catch {
      preflightStatus = 0;
    }
    const put = await fetch(target.signedUrl, {
      method: "PUT",
      headers: { origin, "content-type": "text/plain" },
      body: "bq-sqwad upload check",
    });
    putStatus = put.status;
    putOk = put.ok;
    const allowed = put.headers.get("access-control-allow-origin") ?? "";
    putAllows = allowed === "*" || allowed === origin;
    if (!put.ok) errorCode = errorCodeOf((await put.text().catch(() => "")).slice(0, 400));
    else await put.body?.cancel().catch(() => undefined);
    if (put.ok)
      await createStorageProviderAdapter(configuration)
        .deleteObject(key)
        .catch(() => undefined);
  } catch (error) {
    errorCode = errorCode ?? String(error).slice(0, 60);
  }
  let verdict: StorageCheckResult["verdict"] = "ok";
  let advice = "Phones can upload here.";
  if (!putOk) {
    verdict = putStatus === null ? "error" : "upload_rejected";
    advice =
      putStatus === 403
        ? "Storage refused the upload link (permission or key problem). Check this location's access key."
        : "Storage refused the test file. Uploads to this location will fail.";
  } else if (!preflightAllows || !putAllows) {
    verdict = "browser_blocked";
    advice =
      "Storage accepts files from the server but blocks this website, so phone uploads fail here. Add a CORS rule allowing " +
      origin +
      " (PUT, any header) on this bucket, or give its key permission to change bucket settings.";
  }
  const result: StorageCheckResult = {
    ...base,
    storageHost: host,
    configured: true,
    cors,
    browserPreflight: { status: preflightStatus, allowsWebsite: preflightAllows },
    testUpload: {
      status: putStatus,
      ok: putOk,
      allowsWebsite: putAllows,
      ...(errorCode ? { errorCode } : {}),
    },
    verdict,
    advice,
  };
  await recordUploadDiagnostic(fs, {
    stage: "storage_check",
    attempt: "server",
    outcome: verdict === "ok" ? "ok" : "failed",
    storage: host,
    providerType: base.providerType,
    destinationId,
    httpStatus: putStatus,
    errorKind: verdict,
    detail: [
      "cors:" + cors.step + (cors.status ? "(" + cors.status + ")" : ""),
      "preflight:" + preflightStatus + (preflightAllows ? "/allowed" : "/blocked"),
      "put:" + putStatus + (putAllows ? "/allowed" : "/blocked"),
      errorCode ? "code:" + errorCode : "",
    ]
      .filter(Boolean)
      .join(" "),
  });
  return result;
}

export async function runUploadStorageCheck(
  fs: Firestore,
  origin: string,
): Promise<StorageCheckResult[]> {
  const results: StorageCheckResult[] = [];
  const primary = await loadSourceStorageConfiguration(fs, {});
  results.push(await checkOne(fs, "lovable-source-legacy", primary, origin));
  const rows = await fs.query("storageDestinations", { limit: 50 });
  for (const row of rows) {
    const { __id, ...raw } = row;
    let configuration: StorageDestinationConfiguration;
    try {
      configuration = resolveStorageDestinationConfiguration(
        validateStorageDestinationMetadata({ ...raw, destinationId: __id }),
      );
    } catch {
      continue;
    }
    if (
      !configuration.metadata.enabled ||
      configuration.metadata.mode !== "active" ||
      configuration.metadata.purpose !== "source_media"
    )
      continue;
    results.push(await checkOne(fs, __id, configuration, origin));
  }
  return results;
}
