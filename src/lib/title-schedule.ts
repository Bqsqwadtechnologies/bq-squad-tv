import { z } from "zod";

/** How far ahead an uploader may schedule a title to go live. */
export const MAX_SCHEDULE_AHEAD_DAYS = 365;

/** Turns a `datetime-local` value or ISO string into an ISO timestamp; blank stays unset. */
export function normalizeScheduledPublishAt(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : trimmed;
}

/** Checks a chosen go-live time: in the future (with a little slack) and within a year. */
export function scheduleProblem(
  iso: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "Choose a valid date and time for the title to go live.";
  if (ms < now.getTime() - 5 * 60_000)
    return "The go-live time has already passed. Pick a time in the future or leave it blank.";
  if (ms > now.getTime() + MAX_SCHEDULE_AHEAD_DAYS * 86_400_000)
    return "The go-live time can be at most one year from now.";
  return null;
}

/** Optional go-live time. Blank or null means "as soon as it is approved and ready". */
export function scheduledPublishAtSchema() {
  return z.preprocess(
    normalizeScheduledPublishAt,
    z
      .string()
      .nullable()
      .optional()
      .superRefine((value, ctx) => {
        const problem = scheduleProblem(value ?? null);
        if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
      }),
  );
}

/** A title scheduled for later stays hidden from viewers until its time, even after approval. */
export function isReleased(
  asset: Record<string, unknown> | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!asset) return false;
  const at = asset["scheduledPublishAt"];
  if (typeof at !== "string" || !at) return true;
  const ms = Date.parse(at);
  return !Number.isFinite(ms) || ms <= nowMs;
}

/** Formats a scheduled time for people, in their own timezone. */
export function describeSchedule(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** `datetime-local` value (local time, no zone) to ISO, or "" when blank/invalid. */
export function localDateTimeToIso(value: string): string {
  if (!value) return "";
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}
