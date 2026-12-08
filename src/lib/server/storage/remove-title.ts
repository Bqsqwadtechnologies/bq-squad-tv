// One place that removes a title's stored files and its listings everywhere in the app, so
// File Box deletes, owner deletes and moderation rejections all clean up the same way.
import type { Firestore } from "../firebase-admin";
import { purgeTitleStorage, type TitleStoragePurgeResult } from "./title-purge";

const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

function isLiveRow(row: Record<string, unknown>): boolean {
  return row["hardDeleted"] !== true && !row["purgedAt"] && !row["filesRemovedAt"];
}

/**
 * Other titles that still use this title's uploaded file. A source can be shared in both
 * directions: repeat uploads point at this title (duplicateOfAssetId = this title), this title
 * may itself be a repeat upload of an original, and File Box reuse can point several titles at
 * the same stored object key. Deleting the object in any of those cases broke the other titles
 * ("not finding storage" / FILE_BOX_ITEM_NOT_FOUND), so the source is kept whenever any other
 * live title still references it.
 */
async function titlesSharingSource(
  fs: Firestore,
  assetId: string,
  asset: Record<string, unknown>,
): Promise<string[]> {
  const shared = new Set<string>();
  const duplicates = await fs
    .query("contentAssets", {
      filters: [{ field: "duplicateOfAssetId", op: "EQUAL", value: assetId }],
      limit: 20,
    })
    .catch(() => []);
  for (const row of duplicates) if (row.__id !== assetId && isLiveRow(row)) shared.add(row.__id);

  const originalId =
    typeof asset["duplicateOfAssetId"] === "string" ? asset["duplicateOfAssetId"] : "";
  if (originalId && originalId !== assetId && SAFE_ID.test(originalId)) {
    const original = await fs.getDoc("contentAssets/" + originalId).catch(() => null);
    if (original && isLiveRow(original)) shared.add(originalId);
  }

  const sourceKeys = [
    asset["sourceObjectKey"],
    asset["sourcePath"],
    asset["mediaStoragePath"],
  ].filter((key): key is string => typeof key === "string" && key.trim().length > 0);
  for (const field of ["sourceObjectKey", "sourcePath", "mediaStoragePath"]) {
    for (const key of new Set(sourceKeys)) {
      const rows = await fs
        .query("contentAssets", {
          filters: [{ field, op: "EQUAL", value: key }],
          limit: 20,
        })
        .catch(() => []);
      for (const row of rows) if (row.__id !== assetId && isLiveRow(row)) shared.add(row.__id);
    }
  }
  return [...shared];
}

/**
 * Deletes the title's uploaded source, stream files, artwork and rights evidence from storage.
 * The uploaded source is kept only when another title still plays from it.
 */
export async function purgeTitleFiles(
  fs: Firestore,
  assetId: string,
  asset: Record<string, unknown>,
): Promise<TitleStoragePurgeResult & { sourceKeptForTitles: string[] }> {
  const sharing = await titlesSharingSource(fs, assetId, asset);
  const target =
    sharing.length > 0
      ? { ...asset, sourceObjectKey: null, sourcePath: null, mediaStoragePath: null }
      : asset;
  const purge = await purgeTitleStorage(fs, assetId, target).catch((error) => ({
    objectsDeleted: 0,
    bytesFreed: 0,
    errors: [String(error).slice(0, 120)],
  }));
  return { ...purge, sourceKeptForTitles: sharing };
}

/** Removes every listing that points at the title: catalogue, jobs, uploads, episode, channel. */
export async function removeTitleListings(
  fs: Firestore,
  assetId: string,
  asset: Record<string, unknown>,
  options: { keepAssetRecord?: boolean } = {},
): Promise<void> {
  const sessionIds = [asset["mediaUploadSessionId"], asset["evidenceUploadSessionId"]].filter(
    (value): value is string => typeof value === "string" && SAFE_ID.test(value),
  );
  await Promise.all([
    options.keepAssetRecord ? Promise.resolve() : fs.deleteDoc("contentAssets/" + assetId),
    fs.deleteDoc("videoTranscodeJobs/" + assetId).catch(() => {}),
    fs.deleteDoc("movie_curation_overrides/" + assetId).catch(() => {}),
    ...sessionIds.map((id) => fs.deleteDoc("producerUploadSessions/" + id).catch(() => {})),
  ]);
  if (typeof asset["episodeId"] === "string" && SAFE_ID.test(asset["episodeId"])) {
    await fs.deleteDoc("episodes/" + asset["episodeId"]).catch(() => {});
  }
  if (typeof asset["channelId"] === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(asset["channelId"])) {
    const channel = await fs.getDoc("channels/" + asset["channelId"]).catch(() => null);
    if (channel?.["currentAssetId"] === assetId) {
      await fs.patchDoc("channels/" + asset["channelId"], { currentAssetId: null }).catch(() => {});
    }
  }
}

/** Full removal: stored files plus every listing, including the title record itself. */
export async function removeTitleCompletely(
  fs: Firestore,
  assetId: string,
  asset: Record<string, unknown>,
): Promise<TitleStoragePurgeResult & { sourceKeptForTitles: string[] }> {
  const purge = await purgeTitleFiles(fs, assetId, asset);
  await removeTitleListings(fs, assetId, asset);
  return purge;
}

/** True for titles that have been deleted or removed and must not appear in any list. */
export function isRemovedTitle(asset: Record<string, unknown>): boolean {
  const status = String(asset["status"] ?? "").toLowerCase();
  if (["deleted", "duplicate_removed", "purged", "hard_deleted"].includes(status)) return true;
  return Boolean(asset["deletedAt"] || asset["purgedAt"] || asset["hardDeleted"] === true);
}
