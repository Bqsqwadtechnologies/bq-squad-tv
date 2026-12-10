/** The browser couldn't reach storage at all (blocked by storage settings, or offline). */
export class UploadNetworkError extends Error {
  /** Short reference shown to the user so support can tell where it failed. */
  readonly reference: string;
  readonly sentBytes: number;
  readonly totalBytes: number;
  readonly storageHost: string;
  constructor(url = "", sentBytes = 0, totalBytes = 0) {
    const reference = uploadFailureReference(url, sentBytes, totalBytes);
    super(
      "We couldn't send your video to storage. Please try again in a moment. If it keeps happening, contact support." +
        (reference ? " (Ref: " + reference + ")" : ""),
    );
    this.name = "UploadNetworkError";
    this.reference = reference;
    this.sentBytes = sentBytes;
    this.totalBytes = totalBytes;
    this.storageHost = storageHostOf(url);
  }
}

/** Host name only (never the path or the signed query). */
export function storageHostOf(url: string): string {
  try {
    return url ? new URL(url, "https://tv.bqsqwad.com").host : "";
  } catch {
    return "";
  }
}

/** e.g. "s3.us-west-004.backblazeb2.com · 0.0 of 11.9 MB" — no tokens or paths. */
export function uploadFailureReference(url: string, sentBytes: number, totalBytes: number): string {
  let host = "";
  try {
    host = url ? new URL(url).host : "";
  } catch {
    host = "";
  }
  if (!host) return "";
  const mb = (bytes: number) => (bytes / 1_048_576).toFixed(1);
  return totalBytes > 0 ? host + " · " + mb(sentBytes) + " of " + mb(totalBytes) + " MB" : host;
}

export function isUploadNetworkError(error: unknown): boolean {
  return error instanceof UploadNetworkError;
}

/**
 * Uploads a file to a signed URL and reports real byte progress (0–100 of the transfer).
 * fetch() cannot report upload progress, so this uses XMLHttpRequest.
 */
export function uploadWithProgress(
  url: string,
  file: Blob,
  options: {
    method?: string;
    headers?: Record<string, string>;
    onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<{ ok: boolean; status: number; responseText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(options.method ?? "PUT", url);
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      xhr.setRequestHeader(name, value);
    }
    let sentBytes = 0;
    xhr.upload.onprogress = (event) => {
      sentBytes = event.loaded;
      const total = event.lengthComputable ? event.total : file.size;
      if (!total) return;
      options.onProgress?.(
        Math.min(100, Math.round((event.loaded / total) * 100)),
        event.loaded,
        total,
      );
    };
    xhr.onload = () => {
      const ok = xhr.status >= 200 && xhr.status < 300;
      if (ok) options.onProgress?.(100, file.size, file.size);
      resolve({ ok, status: xhr.status, responseText: xhr.responseText });
    };
    // A network-level XHR error is also what the browser reports when the storage bucket
    // rejects the CORS preflight (missing AllowedOrigins/Methods/Headers), so don't blame the
    // producer's connection only.
    xhr.onerror = () => reject(new UploadNetworkError(url, sentBytes, file.size));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    options.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

/** Storage answered, but refused the file (for example 403 or 400). */
export class UploadHttpError extends Error {
  readonly status: number;
  readonly sentBytes: number;
  readonly storageHost: string;
  constructor(message: string, status: number, url = "", sentBytes = 0) {
    super(message);
    this.name = "UploadHttpError";
    this.status = status;
    this.sentBytes = sentBytes;
    this.storageHost = storageHostOf(url);
  }
}

/** Largest file the server-side backup path accepts (matches the relay route). */
export const RELAY_MAX_BYTES = 95 * 1024 * 1024;

export type UploadDiagnosticReport = {
  flow: "zillionaire" | "producer";
  stage: "transfer" | "relay" | "complete";
  attempt: "pool" | "primary" | "relay";
  outcome: "ok" | "failed";
  storageHost?: string;
  assetId?: string;
  uploadSessionId?: string;
  sentBytes?: number;
  totalBytes?: number;
  httpStatus?: number;
  errorKind?: string;
};

/** Safe summary of a failed transfer for the diagnostic log. */
export function describeTransferFailure(
  error: unknown,
  url: string,
  totalBytes: number,
): Pick<
  UploadDiagnosticReport,
  "storageHost" | "sentBytes" | "totalBytes" | "httpStatus" | "errorKind"
> {
  if (error instanceof UploadNetworkError)
    return {
      storageHost: error.storageHost || storageHostOf(url),
      sentBytes: error.sentBytes,
      totalBytes,
      errorKind: "NETWORK_OR_CORS",
    };
  if (error instanceof UploadHttpError)
    return {
      storageHost: error.storageHost || storageHostOf(url),
      sentBytes: error.sentBytes,
      totalBytes,
      httpStatus: error.status,
      errorKind: "STORAGE_HTTP_" + error.status,
    };
  return { storageHost: storageHostOf(url), totalBytes, errorKind: "UNKNOWN" };
}

/**
 * Sends a short, safe record of an upload step to the server log (host name,
 * byte counts, status code). Never includes the signed link. Never throws.
 */
export async function reportUploadDiagnostic(
  headers: Record<string, string>,
  report: UploadDiagnosticReport,
): Promise<void> {
  try {
    await fetch("/api/public/v1/storage/upload-diagnostics", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        ...report,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      }),
      keepalive: true,
    });
  } catch {
    // Diagnostics must never get in the way of an upload.
  }
}

/**
 * Backup upload path: sends the file to our own website, which passes it on to
 * the same private storage location. Used when the browser can't reach
 * storage directly. Throws with a friendly message on failure.
 */
export async function relayUpload(options: {
  target: { assetId: string } | { uploadSessionId: string };
  file: Blob;
  contentType: string;
  headers: Record<string, string>;
  onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void;
}): Promise<void> {
  const query =
    "assetId" in options.target
      ? "assetId=" + encodeURIComponent(options.target.assetId)
      : "uploadSessionId=" + encodeURIComponent(options.target.uploadSessionId);
  const url = "/api/public/v1/storage/relay?" + query;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers)) {
    if (name.toLowerCase() !== "content-type") headers[name] = value;
  }
  headers["content-type"] = options.contentType;
  const result = await uploadWithProgress(url, options.file, {
    method: "PUT",
    headers,
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
  if (!result.ok) {
    let message = "";
    try {
      const body = JSON.parse(result.responseText) as { message?: string; error?: string };
      message = body.message || body.error || "";
    } catch {
      message = "";
    }
    throw new UploadHttpError(
      message || "We couldn't save your video to storage. Please try again in a moment.",
      result.status,
      url,
    );
  }
}
