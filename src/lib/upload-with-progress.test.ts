import { describe, expect, it } from "vitest";
import { UploadNetworkError, uploadFailureReference } from "./upload-with-progress";

describe("upload failure reference", () => {
  it("shows only the storage host and how far the upload got", () => {
    const ref = uploadFailureReference(
      "https://s3.us-west-004.backblazeb2.com/bucket/secret/path.mp4?X-Amz-Signature=abc",
      0,
      12_478_000,
    );
    expect(ref).toBe("s3.us-west-004.backblazeb2.com · 0.0 of 11.9 MB");
    expect(ref).not.toContain("Signature");
  });

  it("adds the reference to the friendly message", () => {
    const error = new UploadNetworkError("https://x.supabase.co/storage/v1/object?token=t", 0, 0);
    expect(error.message).toContain("(Ref: x.supabase.co)");
    expect(error.message).not.toContain("token");
  });
});
