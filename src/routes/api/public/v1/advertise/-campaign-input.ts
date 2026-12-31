import { z } from "zod";
import { ADVERTISER_CATEGORIES, isUrlSafe } from "@/lib/server/self-serve-ads";
import { AD_CTA_OPTIONS } from "@/lib/ad-cta";
import { AD_RATINGS } from "@/lib/ad-rating";

const httpsUrl = z.string().trim().url().max(2048).refine(isUrlSafe, "Use a public https:// link.");
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const countries = z
  .array(
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/),
  )
  .max(250)
  .default([]);

/** Business details asked once, when the ads account is created, and checked by BQ SQWAD. */
export const businessSchema = z.object({
  accountType: z.enum(["individual", "business"]),
  businessName: text(2, 120),
  contactName: text(2, 120),
  contactEmail: z.string().trim().email().max(254),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{7,20}$/, "Enter a valid phone number."),
  address: text(5, 240),
  city: text(2, 80),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/),
  websiteUrl: httpsUrl,
  privacyPolicyUrl: httpsUrl,
  termsUrl: httpsUrl,
  socialUrl: httpsUrl.optional().nullable().default(null),
  registrationNumber: text(2, 60).optional().nullable().default(null),
  taxId: text(2, 60).optional().nullable().default(null),
  idDocumentUrl: httpsUrl.optional().nullable().default(null),
  businessDocumentUrl: httpsUrl.optional().nullable().default(null),
  arconRegistrationNumber: text(2, 60).optional().nullable().default(null),
});

export const campaignInputSchema = z
  .object({
    title: text(2, 80),
    advertiserName: text(2, 80),
    format: z.enum(["banner", "video", "promo"]),
    /** Producer promotion: shown as a poster banner, or as a video that plays the title's trailer. */
    promoStyle: z.enum(["banner", "video"]).default("banner"),
    category: z.enum(ADVERTISER_CATEGORIES),
    /** The uploader's age rating: "all" shows to everyone, "18" only to viewers 18+. */
    ageRating: z.enum(AD_RATINGS).default("all"),
    /** Banner image (or the poster shown before a video plays). Optional for title promotions. */
    creativeUrl: httpsUrl.optional().nullable(),
    videoUrl: httpsUrl.optional().nullable(),
    durationSeconds: z.number().int().min(5).max(60).default(15),
    clickUrl: httpsUrl.optional().nullable(),
    /** The button on the ad, picked by whoever uploads it ("Watch now", "Buy now", "Visit"…). */
    ctaLabel: z.enum(AD_CTA_OPTIONS).optional().nullable(),
    privacyPolicyUrl: httpsUrl.optional().nullable(),
    termsUrl: httpsUrl.optional().nullable(),
    arconCertificateUrl: httpsUrl.optional().nullable(),
    arconCertificateNumber: text(3, 60).optional().nullable(),
    /** Producer promotion: the approved title being promoted. */
    assetId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional()
      .nullable(),
    targetCountries: countries,
    viewsTarget: z.number().int().min(100).max(100_000_000),
    /** How many days the ad may run after approval; it disappears on that day even if views remain. */
    durationDays: z.number().int().min(1).max(365).default(30),
    platforms: z
      .array(z.enum(["web", "android"]))
      .min(1)
      .max(2)
      .default(["web", "android"]),
    business: businessSchema.optional().nullable(),
    acceptTerms: z.literal(true),
  })
  .refine((value) => value.format !== "video" || !!value.videoUrl, {
    message: "A video link is required for a video ad.",
    path: ["videoUrl"],
  })
  .refine((value) => value.format === "promo" || !!value.creativeUrl, {
    message: "A banner image link is required.",
    path: ["creativeUrl"],
  })
  .refine(
    (value) =>
      value.format === "promo" ||
      (!!value.clickUrl && !!value.privacyPolicyUrl && !!value.termsUrl),
    {
      message: "Your link, privacy policy and terms are required.",
      path: ["clickUrl"],
    },
  )
  .refine((value) => value.format !== "promo" || !!value.assetId, {
    message: "Choose the title to promote.",
    path: ["assetId"],
  });

export type CampaignInput = z.output<typeof campaignInputSchema>;

export const quoteSchema = z.object({
  format: z.enum(["banner", "video", "promo"]),
  targetCountries: countries,
  viewsTarget: z.number().int().min(1).max(100_000_000),
});
