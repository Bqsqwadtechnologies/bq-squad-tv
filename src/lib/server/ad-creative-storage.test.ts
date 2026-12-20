import { describe, expect, it } from "vitest";
import {
  adMediaUrl,
  adStorageBuckets,
  bucketOrderFor,
  isAdMediaUrl,
  uploadOriginFor,
  validateAdUpload,
} from "./ad-creative-storage";

describe("ad creative uploads", () => {
  it("accepts allowed types and returns the extension", () => {
    expect(validateAdUpload("image", "image/png", 1000)).toBe("png");
    expect(validateAdUpload("video", "video/mp4", 50 * 1024 * 1024)).toBe("mp4");
    expect(validateAdUpload("document", "application/pdf", 1000)).toBe("pdf");
  });

  it("rejects wrong types, empty and oversized files", () => {
    expect(() => validateAdUpload("image", "text/html", 10)).toThrow(/isn't allowed/);
    expect(() => validateAdUpload("video", "image/png", 10)).toThrow(/isn't allowed/);
    expect(() => validateAdUpload("image", "image/png", 0)).toThrow(/empty/);
    expect(() => validateAdUpload("image", "image/png", 11 * 1024 * 1024)).toThrow(/too large/);
    expect(() => validateAdUpload("video", "video/mp4", 301 * 1024 * 1024)).toThrow(/too large/);
  });

  it("uses a 20-bucket ads pool and spreads uploads over it", () => {
    const pool = adStorageBuckets({});
    expect(pool).toHaveLength(20);
    expect(pool[0]).toBe("bucket-1");
    expect(pool[19]).toBe("bucket-20");
    expect(adStorageBuckets({ AD_STORAGE_BUCKETS: "ads-a, ads-b" })).toEqual(["ads-a", "ads-b"]);
    const order = bucketOrderFor("up_0123456789abcdef0123", pool);
    expect(new Set(order)).toEqual(new Set(pool));
    const starts = new Set(
      Array.from(
        { length: 200 },
        (_, i) => bucketOrderFor(`up_${String(i).padStart(20, "0")}`, pool)[0],
      ),
    );
    expect(starts.size).toBeGreaterThan(10);
  });

  it("builds a streaming link that always resolves to the right bucket", () => {
    const url = adMediaUrl("https://tv.bqsqwad.com/", "up_0123456789abcdef0123");
    expect(url).toBe(
      "https://tv.bqsqwad.com/api/public/v1/advertise/media/up_0123456789abcdef0123",
    );
    expect(isAdMediaUrl(url)).toBe(true);
    expect(isAdMediaUrl("https://example.com/a.mp4")).toBe(false);
  });

  it("only opens uploads for the site's own origins", () => {
    const own = new Request("https://tv.bqsqwad.com/api/x", {
      headers: { origin: "https://tv.bqsqwad.com" },
    });
    expect(uploadOriginFor(own)).toBe("https://tv.bqsqwad.com");
    const evil = new Request("https://tv.bqsqwad.com/api/x", {
      headers: { origin: "https://evil.example" },
    });
    expect(() => uploadOriginFor(evil)).toThrow(/BQ SQWAD site/);
  });
});
