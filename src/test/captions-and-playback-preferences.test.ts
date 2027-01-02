import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCaptions, serializeVtt } from "@/lib/server/vtt";
import { normalizePlaybackPreferences } from "@/lib/playback-preferences";
import { translateCues } from "@/lib/server/caption-translation";

describe("caption files", () => {
  it("reads WebVTT and SRT and keeps every timing", () => {
    const srt =
      "1\r\n00:00:01,000 --> 00:00:02,500\r\nHello\r\nthere\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nBye\r\n";
    const cues = parseCaptions(srt);
    expect(cues).toEqual([
      { timing: "00:00:01.000 --> 00:00:02.500", text: "Hello\nthere" },
      { timing: "00:00:03.000 --> 00:00:04.000", text: "Bye" },
    ]);
    const vtt = serializeVtt(cues);
    expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
    expect(parseCaptions(vtt)).toEqual(cues);
  });

  it("skips header and NOTE blocks", () => {
    const cues = parseCaptions(
      "WEBVTT\n\nNOTE made by hand\n\n00:01.000 --> 00:02.000 align:start\nHi\n",
    );
    expect(cues).toEqual([{ timing: "00:01.000 --> 00:02.000 align:start", text: "Hi" }]);
  });
});

describe("synced playback preferences", () => {
  it("falls back to safe defaults for unknown values", () => {
    expect(
      normalizePlaybackPreferences({
        subtitlesEnabled: "yes",
        subtitleLanguage: "klingon",
        audioLanguage: "fr",
        captionSize: "huge",
      }),
    ).toEqual({
      subtitlesEnabled: false,
      subtitleLanguage: "original",
      audioLanguage: "fr",
      captionSize: "medium",
    });
  });
});

describe("automatic caption translation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env["LOVABLE_API_KEY"];
  });

  const cues = [
    { timing: "00:01.000 --> 00:02.000", text: "Good morning" },
    { timing: "00:03.000 --> 00:04.000", text: "Let's go" },
  ];

  it("translates text and keeps timings", async () => {
    process.env["LOVABLE_API_KEY"] = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          choices: [{ message: { content: JSON.stringify({ lines: ["Bonjour", "Allons-y"] }) } }],
        }),
      ),
    );
    await expect(translateCues(cues, "fr")).resolves.toEqual([
      { timing: "00:01.000 --> 00:02.000", text: "Bonjour" },
      { timing: "00:03.000 --> 00:04.000", text: "Allons-y" },
    ]);
  });

  it("keeps the original words when the reply does not line up", async () => {
    process.env["LOVABLE_API_KEY"] = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          choices: [{ message: { content: JSON.stringify({ lines: ["Bonjour"] }) } }],
        }),
      ),
    );
    await expect(translateCues(cues, "fr")).resolves.toEqual(cues);
  });

  it("reports unavailable when no AI key is configured", async () => {
    await expect(translateCues(cues, "fr")).rejects.toMatchObject({
      code: "TRANSLATION_UNAVAILABLE",
    });
  });
});
