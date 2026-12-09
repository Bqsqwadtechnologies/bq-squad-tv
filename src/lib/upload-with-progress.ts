/** The browser couldn't reach storage at all (blocked by storage settings, or offline). */
export class UploadNetworkError extends Error {
  /** Short reference shown to the user so support can tell where it failed. */
  readonly reference: string;
  constructor(url = "", sentBytes = 0, totalBytes = 0) {
    const reference = uploadFailureReference(url, sentBytes, totalBytes);
    super(
      "We couldn't send your video to storage. Please try again in a moment. If it keeps happening, contact support." +
        (reference ? " (Ref: " + reference + ")" : ""),
    );
    this.name = "UploadNetworkError";
    this.reference = reference;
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
