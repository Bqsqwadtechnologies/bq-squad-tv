/**
 * Age ratings for BQ SQWAD ads. The uploader picks one when placing the ad and the
 * Zillionaire can change it after watching the ad. "All ages" ads show to every viewer,
 * signed in or not. "18+" ads only show to signed-in viewers whose date of birth given
 * at registration makes them 18 or older.
 */
export const AD_RATINGS = ["all", "18"] as const;
export type AdRating = (typeof AD_RATINGS)[number];

export const AD_RATING_LABEL: Record<AdRating, string> = {
  all: "All ages",
  "18": "18+",
};

const ADULT_LABELS = new Set(["18", "18+", "r", "r18", "r18+", "nc-17", "tv-ma", "adult", "xxx"]);

/** Reads a stored rating ("G", "18", "18+"…) as one of the ad ratings. Unrated = all ages. */
export function readAdRating(value: unknown): AdRating {
  const label = typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, "") : "";
  return ADULT_LABELS.has(label) ? "18" : "all";
}

/** The value saved on the ad for a rating. */
export function storedAdRating(rating: AdRating): "G" | "18" {
  return rating === "18" ? "18" : "G";
}
