/**
 * Upload fingerprint shared by the browser and the server.
 *
 * It matches the server's exact-duplicate `fileHash`
 * (SHA-256 of the first 512 bytes followed by the file size as a 64-bit
 * big-endian integer), so a video can be recognised as already being in the
 * File Box before any bytes are uploaded. Only 512 bytes are read, so it is
 * instant even for multi-gigabyte files on mobile.
 */
export const FINGERPRINT_HEADER_BYTES = 512;

export function fingerprintInput(headerBytes: Uint8Array, sizeBytes: number): Uint8Array {
  const header = headerBytes.subarray(0, FINGERPRINT_HEADER_BYTES);
  const out = new Uint8Array(header.length + 8);
  out.set(header, 0);
  const view = new DataView(out.buffer, out.byteOffset + header.length, 8);
  view.setBigUint64(0, BigInt(sizeBytes), false);
  return out;
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readBlob(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  // Older Android WebViews have no Blob.arrayBuffer().
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/** Returns the 64-character hex fingerprint, or null when the browser cannot compute it. */
export async function computeUploadFingerprint(file: Blob): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const header = new Uint8Array(await readBlob(file.slice(0, FINGERPRINT_HEADER_BYTES)));
    const input = fingerprintInput(header, file.size);
    const digest = await subtle.digest(
      "SHA-256",
      input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer,
    );
    return toHex(digest);
  } catch {
    return null;
  }
}
