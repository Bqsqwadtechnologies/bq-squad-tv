import { ApiError } from "../firebase-admin";
import { b2Request } from "./providers";
import type { StorageDestinationConfiguration } from "./registry";

/**
 * Split (multipart) uploads to Backblaze B2.
 *
 * Large videos are sent as several pieces at once instead of one long request. That is faster
 * on most connections, and a dropped connection only re-sends the piece it interrupted.
 * The server starts and finishes the upload; the browser only receives signed links per piece.
 */

const MIB = 1024 * 1024;
/** Backblaze accepts pieces of at least 5 MB (except the last) and at most 10,000 pieces. */
export const MULTIPART_MIN_PART_BYTES = 5 * MIB;
// 8 MB parts keep six uploads running in parallel even for mid-size videos.
export const MULTIPART_DEFAULT_PART_BYTES = 8 * MIB;
export const MULTIPART_MAX_PARTS = 10_000;
/** Largest single video the split upload accepts. */
export const MULTIPART_MAX_FILE_BYTES = 50 * 1024 * MIB;
/** How many piece links one request may ask for. */
export const MULTIPART_SIGN_BATCH = 100;

export type MultipartPlan = { partSize: number; partCount: number };

/** Piece size and count for a file: 8 MiB pieces, larger only when the file needs it. */
export function planMultipartUpload(sizeBytes: number): MultipartPlan {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1)
    throw new ApiError(400, "UPLOAD_SIZE_INVALID", "The upload size is invalid.");
  if (sizeBytes > MULTIPART_MAX_FILE_BYTES)
    throw new ApiError(413, "UPLOAD_TOO_LARGE", "This video is larger than the supported limit.");
  const needed = Math.ceil(sizeBytes / MULTIPART_MAX_PARTS);
  const partSize = Math.max(MULTIPART_DEFAULT_PART_BYTES, Math.ceil(needed / MIB) * MIB);
  return { partSize, partCount: Math.max(1, Math.ceil(sizeBytes / partSize)) };
}

function requireB2(config: StorageDestinationConfiguration): void {
  if (
    config.metadata.providerType !== "backblaze_b2" ||
    config.configurationStatus !== "configured"
  )
    throw new ApiError(409, "MULTIPART_NOT_SUPPORTED", "This storage does not take split uploads.");
}

function xmlValues(xml: string, tag: string): string[] {
  const out: string[] = [];
  const pattern = new RegExp("<" + tag + ">([^<]*)</" + tag + ">", "g");
  for (let match = pattern.exec(xml); match; match = pattern.exec(xml)) out.push(match[1] ?? "");
  return out;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Starts a split upload and returns its upload ID. */
export async function startB2MultipartUpload(
  config: StorageDestinationConfiguration,
  key: string,
  contentType: string,
): Promise<string> {
  requireB2(config);
  const response = await b2Request(config, "POST", key, undefined, contentType, { uploads: "" });
  const text = await response.text().catch(() => "");
  const uploadId = xmlValues(text, "UploadId")[0];
  if (!response.ok || !uploadId)
    throw new ApiError(
      503,
      "MULTIPART_START_FAILED",
      "Storage could not start the upload. Please try again.",
    );
  return uploadId;
}

export type UploadedPart = { partNumber: number; etag: string; sizeBytes: number };

/** Every piece storage has received for a split upload. */
export async function listB2UploadedParts(
  config: StorageDestinationConfiguration,
  key: string,
  uploadId: string,
): Promise<UploadedPart[]> {
  requireB2(config);
  const parts: UploadedPart[] = [];
  let marker = "";
  for (let page = 0; page < 20; page++) {
    const query: Record<string, string> = { uploadId, "max-parts": "1000" };
    if (marker) query["part-number-marker"] = marker;
    const response = await b2Request(config, "GET", key, undefined, undefined, query);
    const text = await response.text().catch(() => "");
    if (!response.ok)
      throw new ApiError(
        503,
        "MULTIPART_LIST_FAILED",
        "Storage could not confirm the uploaded pieces. Please try again.",
      );
    const blocks = text.match(/<Part>[\s\S]*?<\/Part>/g) ?? [];
    for (const block of blocks) {
      const partNumber = Number(xmlValues(block, "PartNumber")[0]);
      const etag = unescapeXml(xmlValues(block, "ETag")[0] ?? "");
      const sizeBytes = Number(xmlValues(block, "Size")[0]);
      if (Number.isSafeInteger(partNumber) && etag) parts.push({ partNumber, etag, sizeBytes });
    }
    const truncated = xmlValues(text, "IsTruncated")[0] === "true";
    marker = xmlValues(text, "NextPartNumberMarker")[0] ?? "";
    if (!truncated || !marker) break;
  }
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

/**
 * Finishes a split upload after checking every expected piece arrived. The piece list comes
 * from storage itself, so the browser never needs to read response headers.
 */
export async function completeB2MultipartUpload(
  config: StorageDestinationConfiguration,
  key: string,
  uploadId: string,
  expected: { partCount: number; sizeBytes: number },
): Promise<void> {
  const parts = await listB2UploadedParts(config, key, uploadId);
  const numbers = new Set(parts.map((part) => part.partNumber));
  const missing: number[] = [];
  for (let n = 1; n <= expected.partCount; n++) if (!numbers.has(n)) missing.push(n);
  if (missing.length > 0)
    throw new ApiError(
      409,
      "MULTIPART_PARTS_MISSING",
      "Some pieces of the video have not reached storage yet.",
      { missingParts: missing.slice(0, 200) },
    );
  const used = parts.filter((part) => part.partNumber <= expected.partCount);
  const total = used.reduce(
    (sum, part) => sum + (Number.isFinite(part.sizeBytes) ? part.sizeBytes : 0),
    0,
  );
  if (total > 0 && total !== expected.sizeBytes)
    throw new ApiError(
      400,
      "UPLOAD_SIZE_MISMATCH",
      "The uploaded file size does not match the selected file. Please upload it again.",
    );
  const body =
    "<CompleteMultipartUpload>" +
    used
      .map(
        (part) =>
          "<Part><PartNumber>" +
          part.partNumber +
          "</PartNumber><ETag>" +
          xmlEscape(part.etag) +
          "</ETag></Part>",
      )
      .join("") +
    "</CompleteMultipartUpload>";
  const response = await b2Request(
    config,
    "POST",
    key,
    new TextEncoder().encode(body),
    "application/xml",
    { uploadId },
  );
  const text = await response.text().catch(() => "");
  // S3 can report a failure inside a 200 response body.
  if (!response.ok || /<Error>/.test(text))
    throw new ApiError(
      503,
      "MULTIPART_COMPLETE_FAILED",
      "Storage could not finish the upload. Please try again.",
    );
}

/** Cancels a split upload and frees the pieces already stored. Never throws. */
export async function abortB2MultipartUpload(
  config: StorageDestinationConfiguration,
  key: string,
  uploadId: string,
): Promise<void> {
  try {
    requireB2(config);
    const response = await b2Request(config, "DELETE", key, undefined, undefined, { uploadId });
    await response.body?.cancel().catch(() => undefined);
  } catch {
    // Best effort: unfinished uploads are also cleaned up by bucket lifecycle rules.
  }
}
