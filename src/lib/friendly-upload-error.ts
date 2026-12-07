/**
 * Turns upload failures into short, polite messages people can act on.
 * Internal infrastructure details (storage pools, providers, capacity) are
 * never shown to producers or the owner on upload screens.
 */

export const OFFLINE_MESSAGE =
  "You seem to be offline. Please turn on your mobile data or Wi-Fi, then try again.";
export const TEMPORARY_UPLOAD_MESSAGE =
  "We couldn't finish your upload just now. Please try again in a few minutes.";

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  filename: "Video file",
  sizeBytes: "Video file",
  mimeType: "Video file",
  description: "Description",
  genre: "Genre",
  language: "Language",
  ageRating: "Age rating",
  productionYear: "Production year",
  copyrightHolderName: "Copyright holder / owner name",
  licenseType: "Licence type",
  seriesId: "Series",
  seasonId: "Season",
  episodeNumber: "Episode number",
  regionAvailability: "Country visibility",
  territoryCodes: "Country visibility",
  ownershipDeclaration: "Ownership confirmation",
  copyrightDeclaration: "Copyright confirmation",
  channelId: "Channel",
  category: "Category",
  contentType: "Content type",
  validFrom: "Licence start date",
  validUntil: "Licence end date",
  platforms: "Platforms",
};

type ApiErrorPayload = {
  code?: string;
  message?: string;
  error?: string;
  issues?: unknown;
};

export function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function fieldsFromIssues(issues: unknown): string[] {
  if (!Array.isArray(issues)) return [];
  const labels = new Set<string>();
  for (const issue of issues) {
    const text = String(issue ?? "");
    const field = text.includes(":")
      ? (text.slice(0, text.indexOf(":")).trim().split(".")[0] ?? "")
      : "";
    if (field) labels.add(FIELD_LABELS[field] ?? field);
  }
  return [...labels];
}

/** Friendly message for a failed API response (status + parsed JSON body). */
export function friendlyApiError(
  status: number,
  payload: ApiErrorPayload | null | undefined,
): string {
  const code = String(payload?.code ?? "");
  const serverMessage = String(payload?.message || payload?.error || "");

  const fields = fieldsFromIssues(payload?.issues);
  if (fields.length > 0) {
    return "Please complete or correct: " + fields.join(", ") + ".";
  }
  if (status === 507 || code.startsWith("STORAGE_") || code === "UPLOAD_STORAGE_UNAVAILABLE") {
    return TEMPORARY_UPLOAD_MESSAGE;
  }
  if (status === 401 || code === "AUTH_EXPIRED" || code === "UNAUTHENTICATED") {
    return "Your sign-in has expired. Please sign in again and retry the upload.";
  }
  if (status === 413 || code === "UPLOAD_TOO_LARGE") {
    return "This video is too large to upload here. Please use a file smaller than 5 GB.";
  }
  if (status === 415 || code === "UPLOAD_TYPE_NOT_ALLOWED") {
    return "Please choose an MP4, MOV, MKV or WebM video.";
  }
  if (status === 429 || code === "RATE_LIMITED") {
    return "You've made several upload attempts in a short time. Please wait a few minutes and try again.";
  }
  if (status >= 500) return TEMPORARY_UPLOAD_MESSAGE;
  // 4xx messages from the server are already filtered for internal details and
  // describe something the person can fix (for example a missing confirmation).
  return serverMessage || TEMPORARY_UPLOAD_MESSAGE;
}

/** Reads a failed response body safely and returns a friendly message. */
export async function readFriendlyApiError(response: Response): Promise<string> {
  let payload: ApiErrorPayload | null = null;
  try {
    payload = (await response.clone().json()) as ApiErrorPayload;
  } catch {
    payload = null;
  }
  return friendlyApiError(response.status, payload);
}

/** Friendly message when the direct file transfer to storage fails. */
export function friendlyTransferError(status: number): string {
  if (status === 413)
    return "This video is too large to upload here. Please use a file smaller than 5 GB.";
  if (status === 401 || status === 403)
    return "The secure upload link expired. Please tap Upload again.";
  return TEMPORARY_UPLOAD_MESSAGE;
}

/** Friendly message for any thrown error (network failures, aborted requests…). */
export function friendlyThrownError(error: unknown, fallback = TEMPORARY_UPLOAD_MESSAGE): string {
  if (isOffline()) return OFFLINE_MESSAGE;
  if (error instanceof TypeError) {
    // fetch() rejects with TypeError when the network drops or is unreachable.
    return "We couldn't reach BQ SQWAD TV. Please check that your mobile data or Wi-Fi is on, then try again.";
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return "The upload took too long and was stopped. Please check your connection and try again.";
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export type FileBoxDuplicate = {
  existingAssetId: string;
  existingTitle: string;
  canReuse: boolean;
  inRecovery: boolean;
};

/** When an upload was stopped because the same video is already stored, returns the existing File Box copy. */
export function fileBoxDuplicateFrom(payload: unknown): FileBoxDuplicate | null {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as Record<string, unknown>;
  if (data["code"] !== "MEDIA_ALREADY_IN_FILE_BOX" || typeof data["existingAssetId"] !== "string")
    return null;
  return {
    existingAssetId: data["existingAssetId"],
    existingTitle:
      typeof data["existingTitle"] === "string" ? data["existingTitle"] : "Untitled video",
    canReuse: data["canReuse"] === true,
    inRecovery: data["inRecovery"] === true,
  };
}
