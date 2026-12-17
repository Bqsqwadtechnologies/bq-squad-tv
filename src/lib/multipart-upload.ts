import {
  UploadHttpError,
  UploadNetworkError,
  uploadWithProgress,
} from "@/lib/upload-with-progress";

/**
 * Fast upload for large videos: the file is cut into pieces (16 MiB by default) and several
 * pieces are sent to storage at the same time. A dropped connection only re-sends the piece it
 * interrupted, and each piece is retried a few times before the upload gives up.
 *
 * Only used for the Backblaze storage pool. Small files and other storage keep the plain
 * single-request upload.
 */

/** Files at least this large use the split upload. */
// Split anything over 20 MB into parallel parts: mid-size videos now upload several pieces
// at once instead of one long single request.
export const MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024;
const CONCURRENCY = 6;
const MAX_ATTEMPTS_PER_PART = 6;
const SIGN_BATCH = 50;
/** Re-sign piece links well before Backblaze's one-hour expiry. */
const LINK_LIFETIME_MS = 45 * 60_000;

export type MultipartTarget =
  { kind: "asset"; id: string } | { kind: "producer_session"; id: string };

type Signed = { url: string; signedAt: number };

async function callMultipart<T>(
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetch("/api/public/v1/storage/multipart", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    code?: string;
    message?: string;
  };
  if (!response.ok) {
    const error = new UploadHttpError(
      data.message || data.error || "Storage could not take the upload.",
      response.status,
    ) as UploadHttpError & { code?: string };
    const code = data.code || data.error;
    if (code) error.code = code;
    throw error;
  }
  return data;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("Upload cancelled."));
      },
      { once: true },
    );
  });
}

export async function multipartUpload(options: {
  target: MultipartTarget;
  file: Blob;
  headers: Record<string, string>;
  onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { file, headers, target, signal } = options;
  const total = file.size;
  const start = await callMultipart<{ uploadId: string; partSize: number; partCount: number }>(
    headers,
    { action: "start", target },
  );
  const { uploadId, partSize, partCount } = start;

  const links = new Map<number, Signed>();
  const loadedByPart = new Map<number, number>();
  let lastHost = "";
  const report = () => {
    let loaded = 0;
    for (const value of loadedByPart.values()) loaded += value;
    loaded = Math.min(loaded, total);
    options.onProgress?.(Math.min(99, Math.floor((loaded / total) * 100)), loaded, total);
  };

  async function signFrom(first: number): Promise<void> {
    const numbers: number[] = [];
    for (let n = first; n <= partCount && numbers.length < SIGN_BATCH; n++) {
      const current = links.get(n);
      if (!current || Date.now() - current.signedAt > LINK_LIFETIME_MS) numbers.push(n);
    }
    if (numbers.length === 0) return;
    const signed = await callMultipart<{ parts: Array<{ partNumber: number; url: string }> }>(
      headers,
      { action: "sign", target, uploadId, partNumbers: numbers },
    );
    const now = Date.now();
    for (const part of signed.parts) links.set(part.partNumber, { url: part.url, signedAt: now });
  }

  // One shared sign request at a time, so the six workers don't all ask together.
  let signing: Promise<void> | null = null;
  async function linkFor(partNumber: number): Promise<string> {
    for (let i = 0; i < 3; i++) {
      const current = links.get(partNumber);
      if (current && Date.now() - current.signedAt <= LINK_LIFETIME_MS) return current.url;
      if (!signing) signing = signFrom(partNumber).finally(() => (signing = null));
      await signing;
    }
    const current = links.get(partNumber);
    if (!current) throw new UploadHttpError("Storage could not prepare the upload.", 503);
    return current.url;
  }

  async function sendPart(partNumber: number): Promise<void> {
    const begin = (partNumber - 1) * partSize;
    const blob = file.slice(begin, Math.min(begin + partSize, total));
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_PART; attempt++) {
      if (signal?.aborted) throw new Error("Upload cancelled.");
      try {
        const url = await linkFor(partNumber);
        lastHost = url;
        const result = await uploadWithProgress(url, blob, {
          method: "PUT",
          onProgress: (_p, loaded) => {
            loadedByPart.set(partNumber, loaded);
            report();
          },
          ...(signal ? { signal } : {}),
        });
        if (result.ok) {
          loadedByPart.set(partNumber, blob.size);
          report();
          return;
        }
        lastError = new UploadHttpError(
          "Storage refused part of the video (" + result.status + ").",
          result.status,
          url,
        );
        // An expired or rejected link: sign a new one on the next attempt.
        if (result.status === 403 || result.status === 400) links.delete(partNumber);
      } catch (error) {
        if (signal?.aborted) throw error;
        lastError = error;
      }
      loadedByPart.set(partNumber, 0);
      report();
      await wait(Math.min(15_000, 800 * 2 ** (attempt - 1)), signal);
    }
    throw lastError ?? new UploadNetworkError(lastHost, 0, total);
  }

  let next = 1;
  let failed: unknown = null;
  async function worker(): Promise<void> {
    while (!failed && next <= partCount) {
      const partNumber = next++;
      try {
        await sendPart(partNumber);
      } catch (error) {
        failed = failed ?? error;
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, partCount) }, () => worker()));
    if (failed) throw failed;
    await callMultipart(headers, { action: "complete", target, uploadId });
    options.onProgress?.(100, total, total);
  } catch (error) {
    await callMultipart(headers, { action: "abort", target, uploadId }).catch(() => undefined);
    throw error;
  }
}

/**
 * Sends a file the fastest way available: split parallel upload for large files on the
 * Backblaze pool, otherwise the usual single request to the signed link.
 */
export async function fastUpload(options: {
  target: MultipartTarget;
  multipartAvailable: boolean;
  file: Blob;
  signedUrl: string;
  method?: string;
  putHeaders?: Record<string, string>;
  apiHeaders: Record<string, string>;
  onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; status: number; responseText: string; multipart: boolean }> {
  if (options.multipartAvailable && options.file.size >= MULTIPART_THRESHOLD_BYTES) {
    try {
      await multipartUpload({
        target: options.target,
        file: options.file,
        headers: options.apiHeaders,
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      return { ok: true, status: 200, responseText: "", multipart: true };
    } catch (error) {
      const code = (error as { code?: string }).code;
      // Storage can't take split uploads here, or the files are small enough for one request:
      // fall back to the plain upload rather than failing.
      if (code !== "MULTIPART_NOT_SUPPORTED" || options.file.size > 5_000_000_000) throw error;
    }
  }
  const result = await uploadWithProgress(options.signedUrl, options.file, {
    method: options.method ?? "PUT",
    ...(options.putHeaders ? { headers: options.putHeaders } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return { ...result, multipart: false };
}
