/**
 * The button shown on an ad. Whoever uploads a banner, a video ad or a title promotion picks
 * one of these, so the ad says what a tap does ("Watch now", "Buy now", "Visit"…).
 */
export const AD_CTA_OPTIONS = [
  "Watch now",
  "View now",
  "Visit",
  "Buy now",
  "Shop now",
  "Order now",
  "Book now",
  "Learn more",
  "Sign up",
  "Download",
  "Play now",
  "Listen now",
] as const;

export type AdCta = (typeof AD_CTA_OPTIONS)[number];

/** A stored button label, or the usual one for the kind of ad when none was picked. */
export function adCtaLabel(value: unknown, format?: string | null): AdCta {
  if (typeof value === "string" && (AD_CTA_OPTIONS as readonly string[]).includes(value)) {
    return value as AdCta;
  }
  return format === "promo" ? "Watch now" : "Visit";
}
