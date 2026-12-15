import { describe, expect, it, vi } from "vitest";
import type { Firestore } from "./firebase-admin";
import { DEFAULT_FLAGS, isServerVideoConversionEnabled } from "./flags";

const fsWith = (doc: unknown) =>
  ({ getDoc: vi.fn().mockResolvedValue(doc) }) as unknown as Firestore;

describe("server video conversion switch", () => {
  it("is off unless the owner turns it on", async () => {
    expect(DEFAULT_FLAGS.serverVideoConversion).toBe(false);
    expect(await isServerVideoConversionEnabled(fsWith(null))).toBe(false);
    expect(await isServerVideoConversionEnabled(fsWith({ serverVideoConversion: "yes" }))).toBe(
      false,
    );
    expect(await isServerVideoConversionEnabled(fsWith({ serverVideoConversion: true }))).toBe(
      true,
    );
  });

  it("stays off if the setting cannot be read", async () => {
    const fs = { getDoc: vi.fn().mockRejectedValue(new Error("down")) } as unknown as Firestore;
    expect(await isServerVideoConversionEnabled(fs)).toBe(false);
  });
});
