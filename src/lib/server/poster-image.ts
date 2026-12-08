/** Shared checks for title poster / featured photo uploads. */
export const MAX_POSTER_BYTES = 8 * 1024 * 1024;
export const POSTER_BUCKET = "bq-sqwad-source-media";
export const POSTER_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const EXTENSION_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** Poster ids look like `<uid>_<32 hex>.<ext>` and map to `title-posters/<id>`. */
export const POSTER_ID_PATTERN = /^[A-Za-z0-9]{1,128}_[a-f0-9]{32}\.(jpg|png|webp)$/;

export function posterStoragePath(posterId: string): string | null {
  return POSTER_ID_PATTERN.test(posterId) ? "title-posters/" + posterId : null;
}

export function posterMimeFor(posterId: string): string {
  const ext = posterId.split(".").pop() ?? "";
  return EXTENSION_MIME[ext] ?? "application/octet-stream";
}

export function hasValidImageSignature(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === "image/jpeg")
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === "image/png")
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    );
  if (mimeType === "image/webp")
    return (
      bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
    );
  return false;
}
