import { ApiError, type Firestore } from "../firebase-admin";
import { titlePipelineState, type TitlePipelineState } from "../published-titles";

/**
 * File Box: every source video that has been uploaded stays in exactly one
 * storage location. Before a new upload starts, the upload fingerprint is
 * checked here so the same movie or episode is never stored twice; the
 * existing copy is reused (moved into the new listing) instead.
 */

export type FileBoxMatch = {
  assetId: string;
  title: string;
  ownerUid: string;
  isPlatformAsset: boolean;
  status: string;
  inRecovery: boolean;
  sizeBytes: number | null;
};

const IGNORED_STATUSES = new Set([
  "upload_failed",
  "failed",
  "duplicate_removed",
  "cancelled",
  "canceled",
  "purged",
  "hard_deleted",
]);

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function sizeOf(asset: Record<string, unknown>): number | null {
  for (const key of ["actualSizeBytes", "declaredSizeBytes", "sourceSizeBytes"]) {
    const value = asset[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  }
  return null;
}

/** True when the asset record still holds a stored (or in-flight) source file. */
export function assetHoldsStoredSource(asset: Record<string, unknown>, now = Date.now()): boolean {
  const status = text(asset["status"]).toLowerCase();
  if (IGNORED_STATUSES.has(status)) return false;
  if (asset["hardDeleted"] === true || asset["purgedAt"]) return false;
  if (status === "uploading") {
    const expiresAt = Date.parse(text(asset["uploadExpiresAt"]));
    return Number.isFinite(expiresAt) && expiresAt > now;
  }
  return true;
}

function toMatch(asset: Record<string, unknown> & { __id: string }): FileBoxMatch {
  const status = text(asset["status"]);
  return {
    assetId: asset.__id,
    title: text(asset["title"]) || "Untitled video",
    ownerUid: text(asset["ownerUid"]),
    isPlatformAsset: asset["isPlatformAsset"] === true,
    status,
    inRecovery: status.toUpperCase() === "DELETED" || text(asset["contentStatus"]) === "deleted",
    sizeBytes: sizeOf(asset),
  };
}

/**
 * Finds an existing stored copy of the same video by fingerprint. Uses
 * indexed equality lookups (no catalogue scans) on the verified hash and the
 * fingerprint the browser sent with an in-flight upload.
 */
export async function findFileBoxMatch(
  fs: Firestore,
  input: { fileHash: string; sizeBytes?: number; excludeAssetId?: string },
): Promise<FileBoxMatch | null> {
  if (!/^[a-f0-9]{64}$/.test(input.fileHash)) return null;
  const seen = new Set<string>();
  for (const field of ["fileHash", "clientFileHash", "checksumSha256"]) {
    let rows: Array<Record<string, unknown> & { __id: string }> = [];
    try {
      rows = await fs.query("contentAssets", {
        filters: [{ field, op: "EQUAL", value: input.fileHash }],
        limit: 10,
      });
    } catch (error) {
      console.warn("[file-box] Fingerprint lookup unavailable", field, String(error).slice(0, 120));
      continue;
    }
    for (const row of rows) {
      if (seen.has(row.__id) || row.__id === input.excludeAssetId) continue;
      seen.add(row.__id);
      if (!assetHoldsStoredSource(row)) continue;
      const size = sizeOf(row);
      if (input.sizeBytes && size && size !== input.sizeBytes) continue;
      return toMatch(row);
    }
  }
  return null;
}

/** Whether this user may see and reuse the matched File Box item. */
export function canReuseFileBoxItem(
  match: Pick<FileBoxMatch, "ownerUid" | "isPlatformAsset">,
  user: { uid: string; isOwner: boolean },
): boolean {
  return user.isOwner || match.ownerUid === user.uid;
}

/** The polite 409 shown when a video is already stored. */
export function fileBoxDuplicateError(
  match: FileBoxMatch,
  user: { uid: string; isOwner: boolean },
): ApiError {
  if (!canReuseFileBoxItem(match, user)) {
    return new ApiError(
      409,
      "MEDIA_ALREADY_ON_PLATFORM",
      "This video is already on BQ SQWAD TV, so it can't be uploaded again. If you own the rights to it, please contact support and we'll help.",
      { duplicate: true, canReuse: false },
    );
  }
  const message = match.inRecovery
    ? `This video is already in your File Box as "${match.title}" (in deleted content). Restore it instead of uploading it again.`
    : `This video is already in your File Box as "${match.title}". Use that copy instead of uploading it again.`;
  return new ApiError(409, "MEDIA_ALREADY_IN_FILE_BOX", message, {
    duplicate: true,
    canReuse: !match.inRecovery,
    existingAssetId: match.assetId,
    existingTitle: match.title,
    inRecovery: match.inRecovery,
  });
}

export type FileBoxItem = {
  id: string;
  title: string;
  mediaType: string;
  sourceFilename: string | null;
  sizeBytes: number | null;
  status: string;
  contentStatus: string;
  channelId: string | null;
  seriesId: string | null;
  episodeNumber: number | null;
  ownerUid: string;
  isPlatformAsset: boolean;
  storageLocation: "pool" | "primary";
  inRecovery: boolean;
  duplicateFlagged: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  /** Live processing state: stage, real percentage and a plain-language reason when stuck. */
  pipeline?: TitlePipelineState;
};

export function toFileBoxItem(asset: Record<string, unknown> & { __id: string }): FileBoxItem {
  const match = toMatch(asset);
  const destination = text(asset["sourceDestinationId"]) || text(asset["mediaSourceDestinationId"]);
  return {
    id: asset.__id,
    title: match.title,
    mediaType: text(asset["mediaType"]) || text(asset["contentType"]) || "Video",
    sourceFilename: text(asset["sourceFilename"]) || null,
    sizeBytes: match.sizeBytes,
    status: match.status,
    contentStatus: text(asset["contentStatus"]),
    channelId: text(asset["channelId"]) || null,
    seriesId: text(asset["seriesId"]) || null,
    episodeNumber:
      typeof asset["episodeNumber"] === "number" ? (asset["episodeNumber"] as number) : null,
    ownerUid: match.ownerUid,
    isPlatformAsset: match.isPlatformAsset,
    storageLocation: destination && !destination.includes("legacy") ? "pool" : "primary",
    inRecovery: match.inRecovery,
    duplicateFlagged: asset["duplicateDetected"] === true,
    createdAt: text(asset["createdAt"]) || null,
    updatedAt: text(asset["updatedAt"]) || null,
  };
}

/** Lists the File Box: everything for the owner, a producer's own uploads otherwise. */
export async function listFileBox(
  fs: Firestore,
  user: { uid: string; isOwner: boolean },
): Promise<FileBoxItem[]> {
  const rows = user.isOwner
    ? await fs.query("contentAssets", { limit: 500 })
    : await fs.query("contentAssets", {
        filters: [{ field: "ownerUid", op: "EQUAL", value: user.uid }],
        limit: 500,
      });
  const kept = rows
    .filter((row) => assetHoldsStoredSource(row))
    .filter((row) =>
      Boolean(row["sourcePath"] || row["sourceObjectKey"] || row["mediaStoragePath"]),
    )
    .sort((a, b) => String(b["createdAt"] ?? "").localeCompare(String(a["createdAt"] ?? "")));
  const jobs = new Map<string, Record<string, unknown> | null>();
  await Promise.all(
    kept
      .filter((row) => !(row["status"] === "ready" && row["published"] === true))
      .slice(0, 120)
      .map(async (row) => {
        jobs.set(row.__id, await fs.getDoc("videoTranscodeJobs/" + row.__id).catch(() => null));
      }),
  );
  return kept.map((row) => ({
    ...toFileBoxItem(row),
    pipeline: titlePipelineState(row, jobs.get(row.__id) ?? null),
  }));
}

/** Zillionaire owner and staff with the video module see the whole platform File Box. */
export function fileBoxViewer(
  uid: string,
  access: { isZillionaireOwner: boolean; zillionaireModules?: string[] },
): { uid: string; isOwner: boolean } {
  return {
    uid,
    isOwner: access.isZillionaireOwner || (access.zillionaireModules ?? []).includes("video"),
  };
}
