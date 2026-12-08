// One place that removes a title's stored files and its listings everywhere in the app, so
// File Box deletes, owner deletes and moderation rejections all clean up the same way.
import type { Firestore } from "../firebase-admin";
import { purgeTitleStorage, type TitleStoragePurgeResult } from "./title-purge";

const SAFE_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** Other titles that still play from this title's uploaded file (repeat uploads). */
async function titlesSharingSource(fs: Firestore, assetId: string): Promise<string[]> {
  const rows = await fs
    .query("contentAssets", {
      filters: [{ field: "duplicateOfAssetId", op: "EQUAL", value: assetId }],
      limit: 20,
    })
    .catch(() => []);
  return rows
    .filter((row) => row.__id !== assetId && row["hardDeleted"] !== true && !row["purgedAt"])
    .map((row) => row.__id);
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
  const sharing = await titlesSharingSource(fs, assetId);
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
