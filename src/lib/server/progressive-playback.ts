import { isSafeStoragePath } from "./storage/security";

/**
 * Instant playback on approval.
 *
 * When a reviewer approves an uploaded video (MP4, MOV, M4V, WebM or MKV) whose source file has been verified in storage,
 * the title goes live straight away and plays the uploaded file progressively (HTTP Range
 * requests through the signed streaming proxy). Transcoding to adaptive HLS keeps running in the
 * background; once it completes, `storagePath` points at the HLS manifest and new sessions use
 * HLS automatically. Sessions that started on the progressive file keep playing it.
 */

type Doc = Record<string, unknown>;

export type PlaybackProtocol = "hls" | "progressive";

/**
 * Uploaded containers that are played directly. Uploads are normally repackaged as MP4 in the
 * uploader's browser; MOV/M4V/MKV originals (when the browser could not repackage them) are
 * still played as they are rather than waiting for a server-side converter.
 */
export const PROGRESSIVE_EXTENSION = /\.(?:mp4|m4v|mov|webm|mkv)$/i;

/** Processed adaptive (HLS) output exists for this title. */
export function hasHlsOutput(asset: Doc): boolean {
  const path = asset["storagePath"];
  if (typeof path !== "string") return false;
  const lower = path.toLowerCase();
  if (!(lower.endsWith(".m3u8") || lower.endsWith(".mp4"))) return false;
  return asset["transcodeJobStatus"] === "completed" || typeof asset["hlsManifestKey"] === "string";
}

/** Object key of the uploaded source video, from either the studio or the producer flow. */
export function sourceObjectKeyOf(asset: Doc): string | null {
  for (const field of ["sourceObjectKey", "sourcePath", "mediaStoragePath"]) {
    const value = asset[field];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

/** The uploaded source was confirmed in storage (size/type checked on completion). */
export function isSourceVerified(asset: Doc): boolean {
  if (asset["sourceVerified"] === true || asset["storageVerified"] === true) return true;
  const size = asset["actualSizeBytes"];
  return typeof size === "number" && Number.isSafeInteger(size) && size > 0;
}

/**
 * Key of a verified, directly playable uploaded source, or null when the source
 * cannot be streamed progressively (other container, unverified, unsafe path, or removed).
 */
export function progressiveSourceKey(asset: Doc): string | null {
  const status = String(asset["status"] ?? "").toLowerCase();
  if (["deleted", "rejected", "blocked", "duplicate_removed", "removed"].includes(status))
    return null;
  if (String(asset["contentStatus"] ?? "").toLowerCase() === "blocked") return null;
  if (typeof asset["sourceFileDeletedAt"] === "string") return null;
  const key = sourceObjectKeyOf(asset);
  if (!key || !PROGRESSIVE_EXTENSION.test(key) || !isSafeStoragePath(key)) return null;
  return isSourceVerified(asset) ? key : null;
}

/** Title is live on its uploaded source file while HLS processing has not finished. */
export function isProgressiveLive(asset: Doc): boolean {
  return (
    asset["playbackProtocol"] === "progressive" &&
    !hasHlsOutput(asset) &&
    progressiveSourceKey(asset) !== null
  );
}

/**
 * Asset view whose source binding fields are filled from the producer-flow names, so storage
 * helpers that read `sourceDestinationId` / `sourceBucket` find producer uploads too.
 */
export function withSourceBinding(asset: Doc): Doc {
  return {
    ...asset,
    sourceDestinationId:
      (typeof asset["sourceDestinationId"] === "string" && asset["sourceDestinationId"]) ||
      (typeof asset["mediaSourceDestinationId"] === "string" &&
        asset["mediaSourceDestinationId"]) ||
      undefined,
    sourceBucket:
      (typeof asset["sourceBucket"] === "string" && asset["sourceBucket"]) ||
      (typeof asset["mediaSourceBucket"] === "string" && asset["mediaSourceBucket"]) ||
      undefined,
  };
}

/** Browser content type for a progressive source key. */
export function progressiveContentType(key: string): string {
  const lower = key.toLowerCase();
  // Matroska is the container WebM is built on; browsers that play it accept it as WebM.
  if (lower.endsWith(".webm") || lower.endsWith(".mkv")) return "video/webm";
  // MOV and M4V use the same ISO media layout as MP4; labelling them MP4 lets browsers play them.
  return "video/mp4";
}

/**
 * Record a terminal HLS processing failure. A title that is live on its uploaded file keeps
 * playing it (status stays "ready"); any other title becomes "transcode_failed" as before.
 */
export async function markTranscodeFailed(
  fs: {
    getDoc(path: string): Promise<Record<string, unknown> | null>;
    patchDoc(path: string, fields: Record<string, unknown>): Promise<unknown>;
  },
  assetId: string,
  errorCode: string,
  atIso: string,
): Promise<void> {
  const asset = await fs.getDoc("contentAssets/" + assetId).catch(() => null);
  const keepLive = asset !== null && asset["status"] === "ready" && isProgressiveLive(asset);
  await fs.patchDoc("contentAssets/" + assetId, {
    ...(keepLive ? {} : { status: "transcode_failed" }),
    transcodeJobStatus: "failed",
    transcodeErrorCode: errorCode,
    updatedAt: atIso,
  });
}
