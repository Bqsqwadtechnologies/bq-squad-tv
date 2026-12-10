import { describe, expect, it } from "vitest";
import { buildUploadDiagnostic, safeDetail, safeStorageHost } from "./upload-diagnostics";
import {
  describeTransferFailure,
  UploadHttpError,
  UploadNetworkError,
} from "@/lib/upload-with-progress";

const SIGNED =
  "https://s3.us-west-004.backblazeb2.com/bucket/producers/u1/ch/a1/movie.mp4?X-Amz-Credential=KEYID%2F20261210&X-Amz-Signature=abcdef0123456789abcdef0123456789abcdef0123456789";

describe("upload diagnostics redaction", () => {
  it("keeps only the host of a signed link", () => {
    expect(safeStorageHost(SIGNED)).toBe("s3.us-west-004.backblazeb2.com");
    expect(safeStorageHost("not a url with spaces")).toBeNull();
  });

  it("strips links, tokens and keys from free text", () => {
    const text = safeDetail("failed at " + SIGNED + " token=abc123 key=zzz " + "A".repeat(40));
    expect(text).not.toContain("X-Amz");
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("A".repeat(40));
  });

  it("never stores a signed link, path or token in any field", () => {
    const record = buildUploadDiagnostic({
      uid: "user_1",
      flow: "zillionaire",
      stage: "transfer",
      attempt: "pool",
      outcome: "failed",
      storage: SIGNED,
      assetId: "../../etc",
      sentBytes: 1024,
      totalBytes: 12_000_000,
      httpStatus: 403,
      errorKind: "STORAGE_HTTP_403",
      detail: SIGNED,
    });
    const json = JSON.stringify(record);
    expect(json).not.toContain("X-Amz");
    expect(json).not.toContain("producers/");
    expect(record["storageHost"]).toBe("s3.us-west-004.backblazeb2.com");
    expect(record["assetId"]).toBeNull();
    expect(record["sentBytes"]).toBe(1024);
    expect(record["httpStatus"]).toBe(403);
  });

  it("rejects unknown stages, attempts and bad numbers", () => {
    const record = buildUploadDiagnostic({
      stage: "bogus" as never,
      attempt: "elsewhere" as never,
      outcome: "ok",
      sentBytes: -5,
      httpStatus: 70000,
    });
    expect(record["stage"]).toBe("transfer");
    expect(record["attempt"]).toBeNull();
    expect(record["sentBytes"]).toBeNull();
    expect(record["httpStatus"]).toBeNull();
  });
});

describe("browser transfer failure summary", () => {
  it("describes a blocked/network failure with host and bytes only", () => {
    const summary = describeTransferFailure(new UploadNetworkError(SIGNED, 0, 500), SIGNED, 500);
    expect(summary).toEqual({
      storageHost: "s3.us-west-004.backblazeb2.com",
      sentBytes: 0,
      totalBytes: 500,
      errorKind: "NETWORK_OR_CORS",
    });
  });

  it("describes a storage refusal with its status", () => {
    const summary = describeTransferFailure(
      new UploadHttpError("Refused", 403, SIGNED, 200),
      SIGNED,
      500,
    );
    expect(summary.httpStatus).toBe(403);
    expect(summary.errorKind).toBe("STORAGE_HTTP_403");
    expect(JSON.stringify(summary)).not.toContain("Signature");
  });
});
