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
    xhr.upload.onprogress = (event) => {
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
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    options.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}
