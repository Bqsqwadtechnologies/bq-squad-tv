import { ApiError, getAdminAccessToken, getFirebaseProjectId } from "./firebase-admin";

/**
 * Ad creatives (banners, video ads, ARCON certificates, business documents) are stored in the
 * project's own Firebase Storage bucket. The browser uploads straight to the bucket through a
 * resumable session the server opens, so large videos upload fast and never pass through the
 * site's server. Files are then played straight from Firebase Storage, which supports seeking
 * (range requests), so ads stream normally. No Cloudflare and no File Box are involved.
 */

const STORAGE_SCOPE = "https://www.googleapis.com/auth/devstorage.read_write";
export const AD_UPLOADS = "adCreativeUploads";

export type AdUploadKind = "image" | "video" | "document";

export const AD_UPLOAD_RULES: Record<
  AdUploadKind,
  { maxBytes: number; types: Record<string, string> }
> = {
  image: {
    maxBytes: 10 * 1024 * 1024,
    types: { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" },
  },
  video: {
    maxBytes: 300 * 1024 * 1024,
    types: { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" },
  },
  document: {
    maxBytes: 15 * 1024 * 1024,
    types: {
      "application/pdf": "pdf",
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
    },
  },
};

/** Checks the file type and size and returns the file extension to store it under. */
export function validateAdUpload(kind: AdUploadKind, contentType: string, sizeBytes: number) {
  const rule = AD_UPLOAD_RULES[kind];
  const ext = rule.types[contentType.toLowerCase()];
  if (!ext) {
    const allowed = Object.values(rule.types)
      .map((e) => e.toUpperCase())
      .join(", ");
    throw new ApiError(400, "AD_UPLOAD_TYPE", `This file type isn't allowed. Use ${allowed}.`);
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new ApiError(400, "AD_UPLOAD_EMPTY", "The file is empty.");
  }
  if (sizeBytes > rule.maxBytes) {
    throw new ApiError(
      400,
      "AD_UPLOAD_TOO_LARGE",
      `The file is too large. The limit is ${Math.round(rule.maxBytes / 1024 / 1024)} MB.`,
    );
  }
  return ext;
}

export function adStorageBuckets(): string[] {
  const configured = process.env["FIREBASE_STORAGE_BUCKET"]?.trim();
  if (configured) return [configured.replace(/^gs:\/\//, "")];
  const projectId = getFirebaseProjectId();
  return [`${projectId}.firebasestorage.app`, `${projectId}.appspot.com`];
}

/** Public Firebase Storage link that streams the file (supports seeking) with its download token. */
export function firebaseDownloadUrl(bucket: string, objectName: string, token: string) {
  return (
    `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/` +
    `${encodeURIComponent(objectName)}?alt=media&token=${encodeURIComponent(token)}`
  );
}

/** True for links that point at files stored in this project's Firebase Storage. */
export function isFirebaseStorageUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "firebasestorage.googleapis.com";
  } catch {
    return false;
  }
}

/** Opens a resumable upload; the browser then sends the file bytes straight to Firebase Storage. */
export async function openResumableUpload(input: {
  objectName: string;
  contentType: string;
  sizeBytes: number;
  origin: string;
  downloadToken: string;
}): Promise<{ bucket: string; uploadUrl: string }> {
  const token = await getAdminAccessToken(STORAGE_SCOPE);
  let lastStatus = 0;
  for (const bucket of adStorageBuckets()) {
    const response = await fetch(
      `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o` +
        `?uploadType=resumable&name=${encodeURIComponent(input.objectName)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-type": input.contentType,
          "x-upload-content-length": String(input.sizeBytes),
          // Lets the browser send the file to this session from the site (CORS).
          origin: input.origin,
        },
        body: JSON.stringify({
          name: input.objectName,
          contentType: input.contentType,
          cacheControl: "public, max-age=31536000, immutable",
          metadata: { firebaseStorageDownloadTokens: input.downloadToken },
        }),
      },
    );
    const uploadUrl = response.headers.get("location");
    if (response.ok && uploadUrl) return { bucket, uploadUrl };
    lastStatus = response.status;
    if (response.status !== 404) break;
  }
  if (lastStatus === 404) {
    throw new ApiError(
      503,
      "AD_STORAGE_NOT_SET_UP",
      "Firebase Storage isn't turned on for this project yet. Turn it on in the Firebase console (Storage → Get started).",
    );
  }
  throw new ApiError(503, "AD_STORAGE_UNAVAILABLE", "File uploads are unavailable right now.");
}

/** Reads the uploaded file's details from Firebase Storage, or null if it isn't there. */
export async function statUploadedObject(bucket: string, objectName: string) {
  const token = await getAdminAccessToken(STORAGE_SCOPE);
  const response = await fetch(
    `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectName)}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new ApiError(503, "AD_STORAGE_UNAVAILABLE", "File uploads are unavailable right now.");
  }
  const body = (await response.json()) as { size?: string; contentType?: string };
  return { sizeBytes: Number(body.size ?? 0), contentType: String(body.contentType ?? "") };
}

/** Removes a rejected upload (wrong size or type) from the bucket. */
export async function deleteUploadedObject(bucket: string, objectName: string) {
  const token = await getAdminAccessToken(STORAGE_SCOPE);
  await fetch(
    `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectName)}`,
    { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
  ).catch(() => undefined);
}

const SITE_ORIGINS = [
  "https://tv.bqsqwad.com",
  "https://bqsqwad.tv",
  "https://www.bqsqwad.tv",
  "https://ads.bqsqwad.com",
];

/** The origin the browser upload comes from; only the site's own origins are accepted. */
export function uploadOriginFor(request: Request): string {
  const own = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (!origin) return own;
  if (
    origin === own ||
    SITE_ORIGINS.includes(origin) ||
    /^https:\/\/[a-z0-9-]+\.lovable\.app$/.test(origin) ||
    /^https:\/\/[a-z0-9-]+\.lovableproject\.com$/.test(origin) ||
    /^http:\/\/localhost(:\d+)?$/.test(origin)
  ) {
    return origin;
  }
  throw new ApiError(403, "AD_UPLOAD_ORIGIN", "Uploads must come from the BQ SQWAD site.");
}
