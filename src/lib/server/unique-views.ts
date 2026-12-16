import { ApiError, encodeFields, type Firestore } from "./firebase-admin";

/**
 * Counts each viewer once per title: a signed-in account by its uid, a signed-out visitor by
 * its guest id (hash of IP + browser). The marker document and the +1 on the title's
 * `viewsCount` are written in one atomic commit; when the marker already exists the commit
 * is rejected and nothing is counted, so replays, refreshes and retries never inflate views.
 */
export async function recordUniqueView(
  fs: Pick<Firestore, "commit" | "docName">,
  assetId: string,
  viewerKey: string,
  now: Date = new Date(),
): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId) || !viewerKey) return false;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("unique-view:v1|" + viewerKey),
  );
  const viewerHash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
  const markerPath = "contentAssetViews/" + assetId + "_" + viewerHash;
  try {
    await fs.commit([
      {
        update: {
          name: fs.docName(markerPath),
          fields: encodeFields({
            assetId,
            viewerHash,
            guest: viewerKey.startsWith("guest_"),
            firstViewedAt: now.toISOString(),
          }),
        },
        currentDocument: { exists: false },
      },
      {
        transform: {
          document: fs.docName("contentAssets/" + assetId),
          fieldTransforms: [{ fieldPath: "viewsCount", increment: { integerValue: "1" } }],
        },
      },
    ]);
    return true;
  } catch (error) {
    // Already counted for this viewer.
    if (error instanceof ApiError && error.code === "CONFLICT") return false;
    throw error;
  }
}
