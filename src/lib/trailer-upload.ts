/**
 * Browser helpers for optional title trailers: check the file (type, size and about five
 * minutes long), then upload it with real progress.
 */

export const TRAILER_MAX_SECONDS = 330; // About five minutes.
export const TRAILER_MAX_BYTES = 1_000_000_000;
export const TRAILER_ACCEPT = "video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov";

/** How long a video file plays, in seconds (0 when the browser cannot tell). */
export function readVideoDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") return resolve(0);
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let settled = false;
    const done = (value: number) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(value) ? value : 0);
    };
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => done(video.duration);
    video.onerror = () => done(0);
    setTimeout(() => done(0), 8000);
    video.src = url;
  });
}

/** A friendly problem with the chosen trailer, or null when it is fine. */
export async function trailerFileProblem(file: File): Promise<string | null> {
  const name = file.name.toLowerCase();
  const typeOk =
    ["video/mp4", "video/webm", "video/quicktime"].includes(file.type) ||
    /\.(mp4|m4v|webm|mov)$/.test(name);
  if (!typeOk) return "Upload the trailer as an MP4, WebM or MOV video.";
  if (file.size <= 0) return "This trailer file is empty.";
  if (file.size > TRAILER_MAX_BYTES) return "The trailer must be 1 GB or smaller.";
  const seconds = await readVideoDuration(file);
  if (seconds > TRAILER_MAX_SECONDS) {
    const minutes = Math.floor(seconds / 60);
    return `The trailer is ${minutes} minutes long. Keep it to about 5 minutes.`;
  }
  return null;
}

export function contentTypeFor(file: File): string {
  if (file.type) return file.type;
  const name = file.name.toLowerCase();
  if (name.endsWith(".webm")) return "video/webm";
  if (name.endsWith(".mov")) return "video/quicktime";
  return "video/mp4";
}

/** PUTs a file to a signed storage link with real progress. */
export function putWithProgress(
  url: string,
  file: File,
  contentType: string,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error("The trailer upload was interrupted. Please try again."));
    xhr.onerror = () =>
      reject(new Error("The trailer upload was interrupted. Check your connection."));
    xhr.send(file);
  });
}

async function errorText(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: { message?: string } | string;
    message?: string;
  };
  if (typeof body.error === "string") return body.message || fallback;
  return body.error?.message || body.message || fallback;
}

/**
 * Uploads (or replaces) the trailer of a title that already exists. Used by producers on
 * their titles and by the Zillionaire on any title.
 */
export async function uploadTitleTrailer(
  assetId: string,
  file: File,
  headers: Record<string, string>,
  onProgress: (fraction: number) => void,
): Promise<string> {
  const problem = await trailerFileProblem(file);
  if (problem) throw new Error(problem);
  const endpoint = `/api/public/v1/titles/${encodeURIComponent(assetId)}/trailer`;
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };
  const start = await fetch(endpoint, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      action: "start",
      filename: file.name,
      sizeBytes: file.size,
      contentType: contentTypeFor(file),
    }),
  });
  if (!start.ok) throw new Error(await errorText(start, "The trailer upload could not start."));
  const { uploadId, signedUrl, contentType } = (await start.json()) as {
    uploadId: string;
    signedUrl: string;
    contentType: string;
  };
  await putWithProgress(signedUrl, file, contentType, onProgress);
  const finish = await fetch(endpoint, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ action: "finish", uploadId }),
  });
  if (!finish.ok) throw new Error(await errorText(finish, "The trailer could not be saved."));
  return endpoint;
}

/** Removes a title's trailer. */
export async function removeTitleTrailer(
  assetId: string,
  headers: Record<string, string>,
): Promise<void> {
  const response = await fetch(`/api/public/v1/titles/${encodeURIComponent(assetId)}/trailer`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "remove" }),
  });
  if (!response.ok) throw new Error(await errorText(response, "The trailer could not be removed."));
}
