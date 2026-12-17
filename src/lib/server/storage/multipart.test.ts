import { afterEach, describe, expect, it, vi } from "vitest";
import type { StorageDestinationConfiguration } from "./registry";
import {
  MULTIPART_DEFAULT_PART_BYTES,
  abortB2MultipartUpload,
  completeB2MultipartUpload,
  planMultipartUpload,
  startB2MultipartUpload,
} from "./multipart";
import { createB2PartUploadUrls } from "./transfers";

function configuration(
  providerType: "backblaze_b2" | "lovable_storage" = "backblaze_b2",
): StorageDestinationConfiguration {
  return {
    configurationStatus: "configured",
    missingSecretNames: [],
    metadata: {
      destinationId: "b2_test",
      providerType,
      accountAlias: "Test B2",
      secretPrefix: "STORAGE_B2_01",
      bucketName: "test-bucket",
      region: "us-west-004",
      purpose: "source_media",
      softCapBytes: 9_000_000_000,
      dailyEgressCapBytes: null,
      priority: 1,
      enabled: true,
      accountGroup: "b2:test",
      mode: "active",
      deliveryMode: "direct_signed",
      replicaOf: null,
    },
    credentials: {
      keyId: "AKIDEXAMPLE",
      applicationKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      endpoint: "https://s3.us-west-004.backblazeb2.com",
      bucketId: "bucket-id",
    },
  } as StorageDestinationConfiguration;
}

afterEach(() => vi.unstubAllGlobals());

describe("split (multipart) uploads", () => {
  it("uses 8 MiB pieces and grows them only for huge files", () => {
    expect(planMultipartUpload(100 * 1024 * 1024)).toEqual({
      partSize: MULTIPART_DEFAULT_PART_BYTES,
      partCount: 13,
    });
    const huge = planMultipartUpload(40 * 1024 * 1024 * 1024);
    expect(huge.partCount).toBeLessThanOrEqual(10_000);
    expect(huge.partSize * huge.partCount).toBeGreaterThanOrEqual(40 * 1024 * 1024 * 1024);
    expect(() => planMultipartUpload(0)).toThrow();
    expect(() => planMultipartUpload(60 * 1024 * 1024 * 1024)).toThrow();
  });

  it("signs a link per piece with the part number and upload ID", async () => {
    const [part] = await createB2PartUploadUrls(
      configuration(),
      "producers/u/c/a/film.mp4",
      "up/1+x",
      [3],
    );
    const url = new URL(part!.url);
    expect(url.host + url.pathname).toContain("s3.us-west-004.backblazeb2.com/test-bucket/");
    expect(url.searchParams.get("partNumber")).toBe("3");
    expect(url.searchParams.get("uploadId")).toBe("up/1+x");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/);
  });

  it("refuses split uploads on storage other than Backblaze", async () => {
    await expect(
      createB2PartUploadUrls(configuration("lovable_storage"), "k.mp4", "u", [1]),
    ).rejects.toMatchObject({ code: "MULTIPART_NOT_SUPPORTED" });
    await expect(
      startB2MultipartUpload(configuration("lovable_storage"), "k.mp4", "video/mp4"),
    ).rejects.toMatchObject({ code: "MULTIPART_NOT_SUPPORTED" });
  });

  it("starts an upload and reads the upload ID", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          "<InitiateMultipartUploadResult><UploadId>abc-123</UploadId></InitiateMultipartUploadResult>",
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await startB2MultipartUpload(configuration(), "k/film.mp4", "video/mp4")).toBe(
      "abc-123",
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL | string, RequestInit];
    expect(String(url)).toContain("uploads");
    expect(init.method).toBe("POST");
  });

  it("finishes only when every piece arrived, using the piece list from storage", async () => {
    const listing =
      "<ListPartsResult><IsTruncated>false</IsTruncated>" +
      '<Part><PartNumber>1</PartNumber><ETag>"e1"</ETag><Size>10</Size></Part>' +
      "<Part><PartNumber>2</PartNumber><ETag>&quot;e2&quot;</ETag><Size>5</Size></Part>" +
      "</ListPartsResult>";
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") {
        bodies.push(new TextDecoder().decode(init.body as ArrayBuffer));
        return new Response("<CompleteMultipartUploadResult/>");
      }
      return new Response(listing);
    });
    vi.stubGlobal("fetch", fetchMock);
    await completeB2MultipartUpload(configuration(), "k/film.mp4", "u1", {
      partCount: 2,
      sizeBytes: 15,
    });
    expect(bodies[0]).toContain("<PartNumber>1</PartNumber><ETag>&quot;e1&quot;</ETag>");
    expect(bodies[0]).toContain("<PartNumber>2</PartNumber>");

    await expect(
      completeB2MultipartUpload(configuration(), "k/film.mp4", "u1", {
        partCount: 3,
        sizeBytes: 20,
      }),
    ).rejects.toMatchObject({ code: "MULTIPART_PARTS_MISSING" });
    await expect(
      completeB2MultipartUpload(configuration(), "k/film.mp4", "u1", {
        partCount: 2,
        sizeBytes: 99,
      }),
    ).rejects.toMatchObject({ code: "UPLOAD_SIZE_MISMATCH" });
  });

  it("treats an error inside a successful finish response as a failure", async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === "POST"
        ? new Response("<Error><Code>InternalError</Code></Error>")
        : new Response(
            "<ListPartsResult><Part><PartNumber>1</PartNumber><ETag>e</ETag><Size>4</Size></Part></ListPartsResult>",
          ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      completeB2MultipartUpload(configuration(), "k.mp4", "u", { partCount: 1, sizeBytes: 4 }),
    ).rejects.toMatchObject({ code: "MULTIPART_COMPLETE_FAILED" });
  });

  it("never throws when cancelling", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("offline"))),
    );
    await expect(abortB2MultipartUpload(configuration(), "k.mp4", "u")).resolves.toBeUndefined();
  });
});
