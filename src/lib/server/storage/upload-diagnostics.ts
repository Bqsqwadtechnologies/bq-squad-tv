import type { Firestore } from "../firebase-admin";

/**
 * Upload diagnostics: a short record of each upload step that fails (and the
 * attempt that finally works), so the owner can see exactly where uploads
 * break. Only safe facts are kept: the storage host name, how many bytes got
 * through and status codes. Signed links, tokens, keys and file paths are
 * never stored.
 */

export const UPLOAD_DIAGNOSTIC_STAGES = [
  "intent",
  "cors_setup",
  "transfer",
  "relay",
  "complete",
  "storage_check",
] as const;
export type UploadDiagnosticStage = (typeof UPLOAD_DIAGNOSTIC_STAGES)[number];

export const UPLOAD_DIAGNOSTIC_ATTEMPTS = ["pool", "primary", "relay", "server"] as const;
export type UploadDiagnosticAttempt = (typeof UPLOAD_DIAGNOSTIC_ATTEMPTS)[number];

export const UPLOAD_DIAGNOSTIC_OUTCOMES = ["ok", "failed"] as const;

export type UploadDiagnosticInput = {
  uid?: string | null;
  flow?: string | null;
  stage: UploadDiagnosticStage;
  attempt?: UploadDiagnosticAttempt | null;
  outcome: "ok" | "failed";
  /** A host name or a URL; only the host name is kept. */
  storage?: string | null;
  providerType?: string | null;
  destinationId?: string | null;
  assetId?: string | null;
  uploadSessionId?: string | null;
  sentBytes?: number | null;
  totalBytes?: number | null;
  httpStatus?: number | null;
  errorKind?: string | null;
  detail?: string | null;
  userAgent?: string | null;
};

const RETENTION_MS = 14 * 24 * 60 * 60_000;

/** Keeps only the host name of a URL or host string. Never returns paths or queries. */
export function safeStorageHost(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = String(value).trim();
  let host = "";
  try {
    host = new URL(text.includes("://") ? text : "https://" + text).hostname;
  } catch {
    return null;
  }
  return /^[a-z0-9.-]{1,253}$/i.test(host) ? host.toLowerCase() : null;
}

function safeId(value: string | null | undefined): string | null {
  if (!value) return null;
  return /^[A-Za-z0-9_-]{1,100}$/.test(value) ? value : null;
}

function safeCount(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.round(value), 50_000_000_000);
}

/** Short free text with anything that looks like a link, token or key removed. */
export function safeDetail(value: string | null | undefined, max = 200): string | null {
  if (!value) return null;
  const cleaned = String(value)
    .replace(/https?:\/\/\S+/gi, "[link]")
    .replace(/[A-Za-z0-9_\-+/=]{32,}/g, "[redacted]")
    .replace(/(signature|token|key|secret|credential|authorization)=\S+/gi, "$1=[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

/** Builds the stored record. Exported for tests. */
export function buildUploadDiagnostic(
  input: UploadDiagnosticInput,
  now = new Date(),
): Record<string, unknown> {
  const stage = UPLOAD_DIAGNOSTIC_STAGES.includes(input.stage) ? input.stage : "transfer";
  const attempt =
    input.attempt && UPLOAD_DIAGNOSTIC_ATTEMPTS.includes(input.attempt) ? input.attempt : null;
  const status =
    typeof input.httpStatus === "number" &&
    Number.isInteger(input.httpStatus) &&
    input.httpStatus >= 0 &&
    input.httpStatus <= 999
      ? input.httpStatus
      : null;
  return {
    uid: safeId(input.uid ?? null),
    flow: input.flow === "producer" || input.flow === "zillionaire" ? input.flow : null,
    stage,
    attempt,
    outcome: input.outcome === "ok" ? "ok" : "failed",
    storageHost: safeStorageHost(input.storage ?? null),
    providerType: safeId(input.providerType ?? null),
    destinationId: safeId(input.destinationId ?? null),
    assetId: safeId(input.assetId ?? null),
    uploadSessionId: safeId(input.uploadSessionId ?? null),
    sentBytes: safeCount(input.sentBytes),
    totalBytes: safeCount(input.totalBytes),
    httpStatus: status,
    errorKind: safeId(input.errorKind ?? null),
    detail: safeDetail(input.detail ?? null),
    userAgent: safeDetail(input.userAgent ?? null, 160),
    createdAt: now.toISOString(),
    expireAt: new Date(now.getTime() + RETENTION_MS).toISOString(),
  };
}

/** Saves one diagnostic record. Never throws: diagnostics must not break uploads. */
export async function recordUploadDiagnostic(
  fs: Firestore,
  input: UploadDiagnosticInput,
): Promise<void> {
  try {
    const record = buildUploadDiagnostic(input);
    const id = Date.now().toString(36) + "-" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    await fs.setDoc("uploadDiagnostics/" + id, record);
    console.info(
      "[upload-diagnostic]",
      record["stage"],
      record["attempt"],
      record["outcome"],
      record["storageHost"],
      record["httpStatus"],
      record["errorKind"],
      record["sentBytes"] + "/" + record["totalBytes"],
    );
  } catch (error) {
    console.warn("[upload-diagnostic] could not save", String(error).slice(0, 120));
  }
}

/** Most recent diagnostics, newest first. */
export async function listRecentUploadDiagnostics(
  fs: Firestore,
  limit = 40,
): Promise<Array<Record<string, unknown>>> {
  const rows = await fs.query("uploadDiagnostics", {
    orderByField: "createdAt",
    descending: true,
    limit: Math.max(1, Math.min(limit, 100)),
  });
  return rows.map((row) => {
    const { __id, uid, ...rest } = row;
    return { id: __id, hasUser: Boolean(uid), ...rest };
  });
}
