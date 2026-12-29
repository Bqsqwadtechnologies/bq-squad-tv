/**
 * Top-rated ranking for the home screen (PLAN.md §6b, decision D2).
 *
 * Newer movies with high ratings come first, so a well-rated new release can reach the top
 * instead of old titles holding the spots forever. A movie needs a minimum number of real
 * ratings (10 by default, changeable in Zillionaire → Trending & Rails) before it is ranked,
 * so one 5-star vote cannot put it at #1.
 *
 * Score, in stars:
 *   1. Average rating, pulled slightly towards 3 stars while a title has few ratings
 *      (a title needs many ratings to keep a perfect 5.0).
 *   2. Minus a quarter star for every 3 months since it was published, at most 1.5 stars.
 */

export const DEFAULT_TOP_RATED_MIN_RATINGS = 10;

/** Ratings weight given to the neutral 3-star starting point. */
const PRIOR_STARS = 3;
const PRIOR_WEIGHT = 5;
/** Age penalty: 0.25 stars per 90 days, capped at 1.5 stars (18 months). */
const AGE_PENALTY_PER_DAY = 0.25 / 90;
const MAX_AGE_PENALTY = 1.5;
const DAY_MS = 86_400_000;

export type RankableTitle = {
  averageStars?: number | null;
  ratingCount?: number | null;
  publishedAt?: string | null;
};

function safeNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** True when the title has enough real ratings to be ranked. */
export function isRankable(title: RankableTitle, minRatings = DEFAULT_TOP_RATED_MIN_RATINGS) {
  return Math.floor(safeNumber(title.ratingCount)) >= Math.max(1, Math.floor(minRatings));
}

/** The title's ranking score in stars (higher ranks first). */
export function topRatedScore(title: RankableTitle, now = Date.now()): number {
  const stars = Math.max(0, Math.min(5, safeNumber(title.averageStars)));
  const count = Math.max(0, Math.floor(safeNumber(title.ratingCount)));
  const adjusted = (stars * count + PRIOR_STARS * PRIOR_WEIGHT) / (count + PRIOR_WEIGHT);
  const published = title.publishedAt ? Date.parse(title.publishedAt) : NaN;
  const ageDays = Number.isFinite(published) ? Math.max(0, (now - published) / DAY_MS) : 365;
  const penalty = Math.min(MAX_AGE_PENALTY, ageDays * AGE_PENALTY_PER_DAY);
  return Math.round((adjusted - penalty) * 10_000) / 10_000;
}

/**
 * Ranked list of titles with enough ratings, best first. Ties go to the title with more
 * ratings, then the newer one. Each item gets its 1-based `rank`.
 */
export function rankTopRated<T extends RankableTitle>(
  titles: T[],
  options: { minRatings?: number; now?: number; limit?: number } = {},
): Array<T & { rank: number; rankScore: number }> {
  const now = options.now ?? Date.now();
  const minRatings = options.minRatings ?? DEFAULT_TOP_RATED_MIN_RATINGS;
  return titles
    .filter((title) => isRankable(title, minRatings))
    .map((title) => ({ title, score: topRatedScore(title, now) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const countDiff = safeNumber(b.title.ratingCount) - safeNumber(a.title.ratingCount);
      if (countDiff !== 0) return countDiff;
      return String(b.title.publishedAt ?? "").localeCompare(String(a.title.publishedAt ?? ""));
    })
    .slice(0, options.limit ?? 30)
    .map(({ title, score }, index) => ({ ...title, rank: index + 1, rankScore: score }));
}
