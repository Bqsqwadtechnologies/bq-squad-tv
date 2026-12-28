/**
 * Free trailers for titles. A trailer is a short video (up to about five minutes) that the
 * producer or the Zillionaire uploads with a title. Anyone can watch it for free before
 * paying to watch the title, and a producer can promote a title with its trailer as a video.
 */
import { ApiError, type Firestore } from "@/lib/server/firebase-admin";
import { isSafeStoragePath } from "@/lib/server/storage/security";

/** Private bucket that keeps uploaded trailers. Viewers only ever get short-lived links. */
export const TRAILER_BUCKET = "bq-sqwad-source-media";
export const TRAILER_MAX_BYTES = 1_000_000_000; // 1 GB is plenty for a five-minute trailer.
export const TRAILER_MAX_SECONDS = 330; // About five minutes, with a little room.
export const TRAILER_TYPES = ["video/mp4", "video/webm", "video/quicktime"];

const https = (value: unknown) =>
  typeof value === "string" && /^https:\/\//i.test(value) ? value : null;

/** True when the title has a trailer viewers can watch (uploaded file or an https link). */
export function hasTrailer(asset: Record<string, unknown> | null | undefined): boolean {
  if (!asset) return false;
  const path = asset["trailerStoragePath"];
  return (typeof path === "string" && isSafeStoragePath(path)) || !!https(asset["trailerUrl"]);
}

/** The public, free trailer link for a title, relative to the site. */
export function trailerPath(assetId: string): string {
  return `/api/public/v1/titles/${encodeURIComponent(assetId)}/trailer`;
}

/** The public, free trailer link for a title, as a full https link (for ads and the app). */
export function trailerAbsoluteUrl(assetId: string, request: Request): string {
  const url = new URL(trailerPath(assetId), request.url);
  // Behind the host's proxy the request can arrive as http; viewers always use https.
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") url.protocol = "https:";
  return url.toString();
}

/** A short-lived link to the trailer file itself, or the producer's own https link. */
export async function signedTrailerUrl(
  asset: Record<string, unknown>,
  expiresInSeconds = 3600,
): Promise<string | null> {
  const path = asset["trailerStoragePath"];
  if (typeof path === "string" && isSafeStoragePath(path)) {
    const bucket =
      typeof asset["trailerBucket"] === "string" ? asset["trailerBucket"] : TRAILER_BUCKET;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.storage
      .from(bucket)
      .createSignedUrl(path, expiresInSeconds);
    if (!error && data?.signedUrl) return data.signedUrl;
    console.warn("[trailer] Signed link failed", error?.message?.slice(0, 160));
  }
  return https(asset["trailerUrl"]);
}

/** Only the title's owner (producer) or a Zillionaire with video/content access may change it. */
export async function requireTrailerEditor(
  fs: Firestore,
  user: {
    uid: string;
    email: string | null;
    emailVerified?: boolean;
    customClaims?: Record<string, unknown>;
  },
  asset: Record<string, unknown>,
): Promise<"owner" | "zillionaire"> {
  if (asset["ownerUid"] === user.uid || asset["producerUid"] === user.uid) return "owner";
  const { resolvePlatformAccess, hasModuleAccess } = await import("@/lib/server/roles");
  const access = await resolvePlatformAccess(
    fs,
    user.uid,
    user.email,
    user.customClaims,
    user.emailVerified === true,
  );
  if (
    access.isZillionaireOwner ||
    hasModuleAccess(access.zillionaireModules, "video") ||
    hasModuleAccess(access.zillionaireModules, "content")
  )
    return "zillionaire";
  throw new ApiError(403, "FORBIDDEN", "Only the title's producer can change its trailer.");
}
