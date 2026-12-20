import { describe, expect, it } from "vitest";
import {
  firebaseDownloadUrl,
  isFirebaseStorageUrl,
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

  it("builds a Firebase Storage streaming link", () => {
    const url = firebaseDownloadUrl("bq.firebasestorage.app", "adCreatives/u1/up_1.mp4", "t-1");
    expect(url).toBe(
      "https://firebasestorage.googleapis.com/v0/b/bq.firebasestorage.app/o/adCreatives%2Fu1%2Fup_1.mp4?alt=media&token=t-1",
    );
    expect(isFirebaseStorageUrl(url)).toBe(true);
    expect(isFirebaseStorageUrl("https://example.com/a.mp4")).toBe(false);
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
