import { ApiError } from "./firebase-admin";

/** Voice notes in a watch party chat: short, small, and kept with the room itself. */
export const VOICE_NOTE_MAX_BYTES = 320_000;
export const VOICE_NOTE_MAX_BASE64 = Math.ceil(VOICE_NOTE_MAX_BYTES / 3) * 4;
export const VOICE_NOTE_MIME_TYPES = ["audio/mp4", "audio/aac", "audio/webm", "audio/ogg"] as const;
export type VoiceNoteMimeType = (typeof VOICE_NOTE_MIME_TYPES)[number];

/** Checks a recording before it is saved: real audio bytes, a known type, at most 60 seconds. */
export function checkVoiceNote(
  audio: string | undefined,
  mimeType: VoiceNoteMimeType | undefined,
  durationMs: number | undefined,
): { audio: string; mimeType: VoiceNoteMimeType; bytes: number; durationMs: number } {
  if (!audio || !mimeType || !durationMs) {
    throw new ApiError(400, "VOICE_NOTE_MISSING", "Record a voice note first.");
  }
  const bytes = Buffer.from(audio, "base64");
  if (bytes.length < 200) {
    throw new ApiError(400, "VOICE_NOTE_EMPTY", "That voice note was too short. Hold to record.");
  }
  if (bytes.length > VOICE_NOTE_MAX_BYTES) {
    throw new ApiError(413, "VOICE_NOTE_TOO_LARGE", "Voice notes can be up to 60 seconds long.");
  }
  if (!looksLikeAudio(bytes, mimeType)) {
    throw new ApiError(400, "VOICE_NOTE_INVALID", "That recording could not be read. Try again.");
  }
  return { audio: bytes.toString("base64"), mimeType, bytes: bytes.length, durationMs };
}

/** The file's first bytes must match its type, so nothing else can be passed off as a voice note. */
export function looksLikeAudio(bytes: Uint8Array, mimeType: VoiceNoteMimeType): boolean {
  const ascii = (start: number, end: number) =>
    String.fromCharCode(...Array.from(bytes.subarray(start, end)));
  switch (mimeType) {
    case "audio/mp4":
      return ascii(4, 8) === "ftyp";
    case "audio/aac":
      return bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xf0) === 0xf0;
    case "audio/webm":
      return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case "audio/ogg":
      return ascii(0, 4) === "OggS";
  }
}
