import { describe, expect, it } from "vitest";
import {
  analyzeDocumentBytes,
  buildRejectionMessage,
  compareWithinSubmission,
  decideVerdict,
  detectMimeType,
  readImageSize,
} from "@/lib/server/kyc/fake-scan";

function jpeg(width: number, height: number, extra = "", bodyBytes = 200_000): Uint8Array {
  const exif = [0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66, 0, 0, ...Array(8).fill(0)];
  const text = Array.from(new TextEncoder().encode(extra));
  const com = text.length
    ? [0xff, 0xfe, ((text.length + 2) >> 8) & 0xff, (text.length + 2) & 0xff, ...text]
    : [];
  const sof = [
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    3,
    ...Array(9).fill(0),
  ];
  const body = Array.from({ length: bodyBytes }, (_, i) => (i * 31) % 251);
  return new Uint8Array([
    0xff,
    0xd8,
    ...exif,
    ...com,
    ...sof,
    0xff,
    0xda,
    0,
    2,
    ...body,
    0xff,
    0xd9,
  ]);
}

describe("built-in fake-document scan", () => {
  it("reads JPEG type and size", () => {
    const buf = jpeg(1200, 800);
    expect(detectMimeType(buf)).toBe("image/jpeg");
    expect(readImageSize(buf, "image/jpeg")).toEqual({ width: 1200, height: 800 });
  });

  it("passes a normal camera photo", () => {
    const { flags, report } = analyzeDocumentBytes(jpeg(1600, 1000), "id_front");
    expect(report.hasCameraMetadata).toBe(true);
    expect(decideVerdict(flags)).toBe("clear");
  });

  it("rejects a photo edited in Photoshop", () => {
    const { flags } = analyzeDocumentBytes(jpeg(1600, 1000, "Adobe Photoshop 25.0"), "id_front");
    expect(flags.map((f) => f.code)).toContain("EDITED_WITH_EDITOR");
    expect(decideVerdict(flags)).toBe("likely_fake");
    expect(buildRejectionMessage(flags)).toContain("Photoshop");
  });

  it("rejects AI-generated images", () => {
    const { flags } = analyzeDocumentBytes(
      jpeg(1600, 1000, "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"),
      "selfie",
    );
    expect(flags.map((f) => f.code)).toContain("AI_GENERATED");
  });

  it("rejects images too small to read and files that are not images", () => {
    expect(analyzeDocumentBytes(jpeg(200, 150), "id_front").flags[0]?.code).toBe(
      "TOO_SMALL_TO_READ",
    );
    expect(analyzeDocumentBytes(new Uint8Array(20_000), "id_front").flags[0]?.code).toBe(
      "NOT_A_REAL_IMAGE",
    );
  });

  it("only asks for review for ordinary photo apps", () => {
    const { flags } = analyzeDocumentBytes(jpeg(1600, 1000, "Snapseed 2.0"), "id_front");
    expect(decideVerdict(flags)).toBe("needs_review");
  });

  it("rejects a selfie that is the same file as the ID", () => {
    const a = analyzeDocumentBytes(jpeg(1600, 1000), "id_front").report;
    const b = { ...a, role: "selfie" };
    expect(compareWithinSubmission([a, b])[0]?.code).toBe("SELFIE_IS_ID_PHOTO");
  });
});
