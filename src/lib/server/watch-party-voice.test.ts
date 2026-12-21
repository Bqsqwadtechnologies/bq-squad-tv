import { describe, expect, it } from "vitest";
import { checkVoiceNote, looksLikeAudio, VOICE_NOTE_MAX_BYTES } from "./watch-party-voice";

function mp4(size: number) {
  const bytes = new Uint8Array(size);
  bytes.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70], 0);
  return Buffer.from(bytes).toString("base64");
}

describe("watch party voice notes", () => {
  it("accepts a real recording", () => {
    const note = checkVoiceNote(mp4(4_000), "audio/mp4", 3_000);
    expect(note.bytes).toBe(4_000);
    expect(note.durationMs).toBe(3_000);
  });
  it("refuses empty, oversized or disguised files", () => {
    expect(() => checkVoiceNote(undefined, "audio/mp4", 1_000)).toThrow(/Record a voice note/);
    expect(() => checkVoiceNote(mp4(50), "audio/mp4", 1_000)).toThrow(/too short/);
    expect(() => checkVoiceNote(mp4(VOICE_NOTE_MAX_BYTES + 10), "audio/mp4", 1_000)).toThrow(
      /60 seconds/,
    );
    const png = Buffer.from(new Uint8Array(1_000).fill(0x89)).toString("base64");
    expect(() => checkVoiceNote(png, "audio/mp4", 1_000)).toThrow(/could not be read/);
  });
  it("checks the file type from its first bytes", () => {
    expect(looksLikeAudio(Buffer.from("OggS0000"), "audio/ogg")).toBe(true);
    expect(looksLikeAudio(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), "audio/webm")).toBe(true);
    expect(looksLikeAudio(Buffer.from([0xff, 0xf1, 0, 0]), "audio/aac")).toBe(true);
    expect(looksLikeAudio(Buffer.from("OggS0000"), "audio/webm")).toBe(false);
  });
});
