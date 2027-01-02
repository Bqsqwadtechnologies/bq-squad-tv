// Shared shape of a Continue Watching entry, used by the server, the website and tests.

/** Most titles a viewer sees in Continue Watching at once. */
export const MAX_CONTINUE_WATCHING_ITEMS = 50;

export type ContinueWatchingItem = {
  titleId: string;
  title: string;
  posterUrl: string;
  positionSeconds: number;
  durationSeconds: number;
  progressPercent: number;
  updatedAt: string;
};

/** Turns a saved resume position into a Continue Watching entry; skips broken rows. */
export function toContinueWatchingItem(row: Record<string, unknown>): ContinueWatchingItem | null {
  const titleId = typeof row["titleId"] === "string" ? row["titleId"] : "";
  const position = Number(row["positionSeconds"]);
  const duration = Number(row["durationSeconds"]);
  if (!titleId || !Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) {
    return null;
  }
  const progress = Math.min(99, Math.max(0, Math.round((position / duration) * 100)));
  return {
    titleId,
    title: typeof row["title"] === "string" && row["title"] ? row["title"] : "Untitled",
    posterUrl: typeof row["posterUrl"] === "string" ? row["posterUrl"] : "",
    positionSeconds: Math.max(0, Math.floor(position)),
    durationSeconds: Math.floor(duration),
    progressPercent: progress,
    updatedAt: typeof row["updatedAt"] === "string" ? row["updatedAt"] : "",
  };
}
