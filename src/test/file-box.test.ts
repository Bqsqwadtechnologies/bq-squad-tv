import { describe, expect, it } from "vitest";
import { computeUploadFingerprint } from "@/lib/media-fingerprint";
import { computePerceptualFingerprint } from "@/lib/server/copyright/fingerprint";
import {
  assetHoldsStoredSource,
  canReuseFileBoxItem,
  fileBoxDuplicateError,
  fileBoxViewer,
} from "@/lib/server/storage/file-box";

describe("upload fingerprint", () => {
  it("matches the server's exact-duplicate file hash", async () => {
    const bytes = new Uint8Array(4096).map((_, i) => (i * 31) % 251);
    const browserHash = await computeUploadFingerprint(new Blob([bytes]));
    const serverHash = computePerceptualFingerprint(
      bytes.slice(0, 512),
      undefined,
      bytes.length,
    ).fileHash;
    expect(browserHash).toBe(serverHash);
  });

  it("handles files smaller than the header window", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const browserHash = await computeUploadFingerprint(new Blob([bytes]));
    expect(browserHash).toBe(computePerceptualFingerprint(bytes, undefined, bytes.length).fileHash);
  });
});

describe("File Box rules", () => {
  it("ignores failed, removed and unconfirmed uploads", () => {
    expect(assetHoldsStoredSource({ status: "ready" })).toBe(true);
    expect(assetHoldsStoredSource({ status: "DELETED" })).toBe(false);
    expect(assetHoldsStoredSource({ status: "initializing" })).toBe(false);
    expect(assetHoldsStoredSource({ status: "initializing", actualSizeBytes: 10 })).toBe(true);
    expect(assetHoldsStoredSource({ status: "duplicate_removed" })).toBe(false);
    expect(assetHoldsStoredSource({ status: "upload_failed" })).toBe(false);
    expect(
      assetHoldsStoredSource({ status: "ready", sourceMissingAt: "2026-12-08T00:00:00Z" }),
    ).toBe(false);
    expect(
      assetHoldsStoredSource({
        status: "uploading",
        uploadExpiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
    ).toBe(false);
    expect(
      assetHoldsStoredSource({
        status: "uploading",
        uploadExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).toBe(false);
  });

  it("lets owners and staff reuse, but not other producers", () => {
    expect(
      canReuseFileBoxItem({ ownerUid: "a", isPlatformAsset: false }, { uid: "a", isOwner: false }),
    ).toBe(true);
    expect(
      canReuseFileBoxItem({ ownerUid: "a", isPlatformAsset: false }, { uid: "b", isOwner: false }),
    ).toBe(false);
    expect(
      canReuseFileBoxItem({ ownerUid: "a", isPlatformAsset: true }, { uid: "z", isOwner: true }),
    ).toBe(true);
    expect(
      fileBoxViewer("s", { isZillionaireOwner: false, zillionaireModules: ["video"] }).isOwner,
    ).toBe(true);
  });

  it("explains duplicates politely without leaking other producers' titles", () => {
    const match = {
      assetId: "x1",
      title: "Secret Film",
      ownerUid: "a",
      isPlatformAsset: false,
      status: "ready",
      inRecovery: false,
      sizeBytes: 10,
    };
    const mine = fileBoxDuplicateError(match, { uid: "a", isOwner: false });
    expect(mine.code).toBe("MEDIA_ALREADY_IN_FILE_BOX");
    expect(mine.details?.["existingAssetId"]).toBe("x1");
    const theirs = fileBoxDuplicateError(match, { uid: "b", isOwner: false });
    expect(theirs.code).toBe("MEDIA_ALREADY_ON_PLATFORM");
    expect(theirs.message).not.toContain("Secret Film");
    expect(theirs.details?.["existingAssetId"]).toBeUndefined();
  });
});
