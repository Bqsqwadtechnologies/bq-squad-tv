import { describe, expect, it } from "vitest";
import {
  friendlyApiError,
  friendlyThrownError,
  friendlyTransferError,
  TEMPORARY_UPLOAD_MESSAGE,
} from "@/lib/friendly-upload-error";

describe("friendly upload errors", () => {
  it("never tells people storage is full", () => {
    const message = friendlyApiError(507, {
      code: "STORAGE_CAPACITY_UNAVAILABLE",
      message: "No verified storage location currently has enough safe free space.",
    });
    expect(message).toBe(TEMPORARY_UPLOAD_MESSAGE);
    expect(message.toLowerCase()).not.toContain("storage");
  });
  it("names fields people need to complete", () => {
    expect(
      friendlyApiError(400, {
        code: "INVALID_REQUEST",
        issues: [
          "productionYear: Number must be greater than or equal to 1888",
          "copyrightHolderName: Required",
        ],
      }),
    ).toBe("Please complete or correct: Production year, Copyright holder / owner name.");
  });
  it("explains network failures politely", () => {
    expect(friendlyThrownError(new TypeError("Failed to fetch"))).toContain("mobile data or Wi-Fi");
    expect(friendlyTransferError(500)).toBe(TEMPORARY_UPLOAD_MESSAGE);
  });
});
