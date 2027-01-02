import { isCaptionLanguage } from "@/lib/caption-languages";

/**
 * Subtitle and audio choices saved on the account, so the website and the Android app
 * start every title the same way.
 */
export type PlaybackPreferences = {
  /** Show captions when a title has them. */
  subtitlesEnabled: boolean;
  /** "original" shows captions as uploaded; a language code translates them automatically. */
  subtitleLanguage: string;
  /** "original" keeps the title's main audio; a language code picks that audio track when one exists. */
  audioLanguage: string;
  captionSize: "small" | "medium" | "large";
};

export const DEFAULT_PLAYBACK_PREFERENCES: PlaybackPreferences = {
  subtitlesEnabled: false,
  subtitleLanguage: "original",
  audioLanguage: "original",
  captionSize: "medium",
};

export function normalizePlaybackPreferences(value: unknown): PlaybackPreferences {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const language = (input: unknown) =>
    input === "original" || isCaptionLanguage(input) ? (input as string) : "original";
  const size = raw["captionSize"];
  return {
    subtitlesEnabled: raw["subtitlesEnabled"] === true,
    subtitleLanguage: language(raw["subtitleLanguage"]),
    audioLanguage: language(raw["audioLanguage"]),
    captionSize: size === "small" || size === "large" ? size : "medium",
  };
}
