import { ApiError } from "./firebase-admin";

/**
 * Ad creatives (banners, video ads, ARCON certificates, business documents) are stored in the
 * project's own Lovable Cloud storage, spread across a dedicated pool of 20 buckets
 * (`bucket-1` … `bucket-20`) that movie and series uploads never use. The browser uploads
 * straight to the chosen bucket through a one-time signed upload link the server creates, so
 * large videos never pass through the site's server. Ads are then served through
 * `/api/public/v1/advertise/media/<uploadId>`, which redirects to a short-lived signed link;
 * Lovable Cloud storage answers range requests (206), so video ads stream and seek normally.
 * No Firebase Storage, no Cloudflare and no File Box are involved.
 */

export const AD_UPLOADS = "adCreativeUploads";
export const AD_BUCKET_POOL_SIZE = 20;
const BUCKET_NAME = /^[a-z0-9][a-z0-9._-]{1,62}$/;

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

/** The 20-bucket ads pool. `AD_STORAGE_BUCKETS` (comma separated) may rename the buckets. */
export function adStorageBuckets(env: Record<string, string | undefined> = process.env): string[] {
  const configured = (env["AD_STORAGE_BUCKETS"] ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => BUCKET_NAME.test(name));
  if (configured.length > 0) return [...new Set(configured)];
  return Array.from({ length: AD_BUCKET_POOL_SIZE }, (_, index) => `bucket-${index + 1}`);
}

/** True when a bucket belongs to the ads pool, so the movie pool never registers it. */
export function isAdPoolBucket(
  name: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return adStorageBuckets(env).includes(name);
}

/**
 * Order in which buckets are tried for one upload. The start bucket comes from the upload id,
 * so new uploads spread evenly over the pool (round robin in effect); if a bucket is full or
 * missing, the next one in the pool is used.
 */
export function bucketOrderFor(uploadId: string, buckets: string[] = adStorageBuckets()): string[] {
  if (buckets.length === 0) return [];
  let hash = 0;
  for (const char of uploadId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const start = hash % buckets.length;
  return [...buckets.slice(start), ...buckets.slice(0, start)];
}

/** Link the site hands out for an uploaded ad file; it always resolves to the right bucket. */
export function adMediaUrl(origin: string, uploadId: string): string {
  return `${origin.replace(/\/+$/, "")}/api/public/v1/advertise/media/${uploadId}`;
}

/** True for links that point at ad files stored in the ads pool. */
export function isAdMediaUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      /^\/api\/public\/v1\/advertise\/media\/up_[a-f0-9]{20}$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

async function adminStorage() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin.storage;
}

function isMissingBucket(error: unknown): boolean {
  const text = String((error as { message?: string })?.message ?? error).toLowerCase();
  return text.includes("bucket not found") || text.includes("not found");
}
function isFull(error: unknown): boolean {
  const text = String((error as { message?: string })?.message ?? error).toLowerCase();
  return text.includes("quota") || text.includes("exceeded") || text.includes("too large");
}

/** Creates a one-time signed upload link in the first healthy bucket of the ads pool. */
export async function openAdUpload(input: {
  uploadId: string;
  objectName: string;
}): Promise<{ bucket: string; uploadUrl: string }> {
  const storage = await adminStorage();
  let missing = 0;
  const order = bucketOrderFor(input.uploadId);
  for (const bucket of order) {
    try {
      const { data, error } = await storage.from(bucket).createSignedUploadUrl(input.objectName);
      if (!error && data?.signedUrl) return { bucket, uploadUrl: data.signedUrl };
      if (error && isMissingBucket(error)) missing++;
      else if (error && !isFull(error)) break;
    } catch {
      break;
    }
  }
  if (missing === order.length) {
    throw new ApiError(
      503,
      "AD_STORAGE_NOT_SET_UP",
      "The ad storage buckets (bucket-1 to bucket-20) haven't been created in Lovable Cloud yet.",
    );
  }
  throw new ApiError(503, "AD_STORAGE_UNAVAILABLE", "File uploads are unavailable right now.");
}

/** Reads the uploaded file's size and type from its bucket, or null if it isn't there. */
export async function statUploadedObject(bucket: string, objectName: string) {
  const storage = await adminStorage();
  const slash = objectName.lastIndexOf("/");
  const folder = objectName.slice(0, slash);
  const file = objectName.slice(slash + 1);
  const { data, error } = await storage.from(bucket).list(folder, { search: file, limit: 10 });
  if (error) {
    throw new ApiError(503, "AD_STORAGE_UNAVAILABLE", "File uploads are unavailable right now.");
  }
  const found = data?.find((item) => item.name === file);
  if (!found) return null;
  const meta = (found.metadata ?? {}) as { size?: number; mimetype?: string };
  return { sizeBytes: Number(meta.size ?? 0), contentType: String(meta.mimetype ?? "") };
}

/** Removes a rejected upload (wrong size or type) from its bucket. */
export async function deleteUploadedObject(bucket: string, objectName: string) {
  const storage = await adminStorage();
  await storage
    .from(bucket)
    .remove([objectName])
    .catch(() => undefined);
}

/** Short-lived signed link to stream an ad file (range requests supported). */
export async function signedAdMediaUrl(bucket: string, objectName: string, ttlSeconds = 3600) {
  const storage = await adminStorage();
  const { data, error } = await storage.from(bucket).createSignedUrl(objectName, ttlSeconds);
  if (error || !data?.signedUrl) {
    throw new ApiError(503, "AD_STORAGE_UNAVAILABLE", "This ad file is unavailable right now.");
  }
  return data.signedUrl;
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
