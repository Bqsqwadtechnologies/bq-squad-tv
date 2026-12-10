import { z } from "zod";

/** What the video worker reports after sampling frames for nudity/sexual content. */
export const contentSafetySchema = z
  .object({
    status: z.enum(["checked", "unavailable"]),
    explicit: z.boolean(),
    sampledFrames: z.number().int().min(0).max(1000),
    flaggedFrames: z.number().int().min(0).max(1000),
    maxScore: z.number().finite().min(0).max(1),
    labels: z.array(z.string().regex(/^[A-Z_]{1,40}$/)).max(8),
    model: z.string().max(60).optional(),
  })
  .strict();
export type ContentSafetyReport = z.infer<typeof contentSafetySchema>;

const ADULT_RATINGS = new Set(["18", "18+", "r18", "r18+", "nc-17", "tv-ma", "adult", "xxx"]);

function normalize(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, "") : "";
}

/** The title was deliberately labelled adults-only (18+) by its uploader or a reviewer. */
export function isRatedAdultOnly(asset: Record<string, unknown> | null | undefined): boolean {
  if (!asset) return false;
  return (
    asset["adultOnly"] === true ||
    ADULT_RATINGS.has(normalize(asset["ageRating"])) ||
    ADULT_RATINGS.has(normalize(asset["contentRating"])) ||
    ADULT_RATINGS.has(normalize(asset["maturityRating"]))
  );
}

/** The title was removed (deleted, blocked, taken down) and must never be revived by processing. */
export function isTitleRemoved(asset: Record<string, unknown> | null | undefined): boolean {
  if (!asset) return false;
  const status = String(asset["status"] ?? "").toLowerCase();
  const contentStatus = String(asset["contentStatus"] ?? "").toLowerCase();
  return (
    ["deleted", "blocked", "takedown", "rejected"].includes(status) ||
    ["deleted", "blocked", "takedown"].includes(contentStatus) ||
    typeof asset["deletedAt"] === "string"
  );
}

export type SafetyDecision =
  { kind: "allow" } | { kind: "allow_adult_only" } | { kind: "quarantine"; reason: string };

/**
 * Explicit videos are switched off automatically and kept in Zillionaire → Blocked content,
 * unless they were rated 18+, in which case they stay up for verified adults only.
 */
export function decideContentSafety(
  asset: Record<string, unknown> | null | undefined,
  report: ContentSafetyReport | undefined,
): SafetyDecision {
  if (!report || report.status !== "checked" || !report.explicit) return { kind: "allow" };
  if (isRatedAdultOnly(asset)) return { kind: "allow_adult_only" };
  const labels = report.labels.length ? ` (${report.labels.join(", ").toLowerCase()})` : "";
  return {
    kind: "quarantine",
    reason:
      `Automatic check found nudity or sexual content${labels} in ${report.flaggedFrames} of ` +
      `${report.sampledFrames} sampled frames. It is switched off. Rate it 18+ and unblock it, or delete it.`,
  };
}
