// Removes every stored file that belongs to one title: the uploaded source, the processed
// streaming output under hls/<assetId>/, and the rights evidence. Deletion is always scoped to
// keys recorded on that title, so unrelated bucket content is never touched.
import type { Firestore } from "../firebase-admin";
import { LEGACY_STREAM_DESTINATION_ID, resolveAssetStreamBinding } from "./asset-binding";
import { createStorageProviderAdapter } from "./providers";
import { listAllStorageObjects } from "./listing";
import { loadSourceStorageConfiguration, loadStreamStorageConfiguration } from "./transfers";
import type { StorageDestinationConfiguration } from "./registry";

export type TitleStoragePurgeResult = {
  objectsDeleted: number;
  bytesFreed: number;
  errors: string[];
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export async function purgeTitleStorage(
  fs: Firestore,
  assetId: string,
  asset: Record<string, unknown>,
): Promise<TitleStoragePurgeResult> {
  const result: TitleStoragePurgeResult = { objectsDeleted: 0, bytesFreed: 0, errors: [] };
  const note = (where: string, error: unknown) => {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code: unknown }).code)
        : String(error).slice(0, 120);
    result.errors.push(where + ": " + code);
  };

  // 1. Uploaded source and rights evidence (both live in the source storage).
  const sourceAsset = {
    ...asset,
    sourceDestinationId: str(asset["sourceDestinationId"]) ?? str(asset["mediaSourceDestinationId"]),
    sourceBucket: str(asset["sourceBucket"]) ?? str(asset["mediaSourceBucket"]) ?? undefined,
  };
  if (!sourceAsset.sourceDestinationId) delete (sourceAsset as Record<string, unknown>)["sourceDestinationId"];
  const license =
    asset["license"] && typeof asset["license"] === "object"
      ? (asset["license"] as Record<string, unknown>)
      : {};
  const sourceKeys = [
    ...new Set(
      [
        str(asset["sourceObjectKey"]),
        str(asset["sourcePath"]),
        str(asset["mediaStoragePath"]),
        str(license["evidencePath"]),
      ].filter((key): key is string => Boolean(key)),
    ),
  ];
  if (sourceKeys.length > 0) {
    try {
      const config = await loadSourceStorageConfiguration(fs, sourceAsset);
      const adapter = createStorageProviderAdapter(config);
      for (const key of sourceKeys) {
        try {
          const info = await adapter.headObject(key).catch(() => null);
          await adapter.deleteObject(key);
          result.objectsDeleted += 1;
          result.bytesFreed += info?.sizeBytes ?? 0;
        } catch (error) {
          note("source", error);
        }
      }
    } catch (error) {
      note("source-config", error);
    }
  }

  // 2. Processed streaming output: everything under hls/<assetId>/ on each stream location.
  let binding: ReturnType<typeof resolveAssetStreamBinding> | null = null;
  try {
    binding = resolveAssetStreamBinding(asset, assetId);
  } catch (error) {
    note("stream-binding", error);
  }
  const hasStreamOutput =
    asset["transcodeJobStatus"] === "completed" ||
    Boolean(str(asset["hlsManifestKey"])) ||
    Boolean(str(asset["objectPrefix"])) ||
    Boolean(str(asset["streamDestinationId"]));
  if (binding && hasStreamOutput) {
    const prefix = "hls/" + assetId;
    const destinationIds = [
      ...new Set([binding.streamDestinationId, ...binding.streamReplicaIds]),
    ];
    for (const destinationId of destinationIds) {
      try {
        let config: StorageDestinationConfiguration;
        if (destinationId === LEGACY_STREAM_DESTINATION_ID) {
          config = await loadStreamStorageConfiguration(
            fs,
            { ...asset, streamReplicaIds: [] },
            assetId,
          );
        } else {
          const raw = await fs.getDoc("storageDestinations/" + destinationId);
          if (!raw) continue;
          const { validateStorageDestinationMetadata, resolveStorageDestinationConfiguration } =
            await import("./registry");
          config = resolveStorageDestinationConfiguration(
            validateStorageDestinationMetadata({ ...raw, destinationId }),
          );
        }
        const adapter = createStorageProviderAdapter(config);
        const objects = await listAllStorageObjects(adapter, prefix, { maxPages: 60 });
        for (const object of objects) {
          try {
            await adapter.deleteObject(object.key);
            result.objectsDeleted += 1;
            result.bytesFreed += object.sizeBytes;
          } catch (error) {
            note("stream", error);
          }
        }
      } catch (error) {
        note("stream-" + destinationId, error);
      }
    }
  }
  return result;
}
