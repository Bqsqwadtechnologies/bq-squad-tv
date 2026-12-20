import { z } from "zod";
import { ADVERTISER_CATEGORIES, isUrlSafe } from "@/lib/server/self-serve-ads";

const httpsUrl = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine(isUrlSafe, "Use a public https:// link.");

export const campaignInputSchema = z
  .object({
    title: z.string().trim().min(2).max(80),
    advertiserName: z.string().trim().min(2).max(80),
    format: z.enum(["banner", "video"]),
    category: z.enum(ADVERTISER_CATEGORIES),
    creativeUrl: httpsUrl,
    videoUrl: httpsUrl.optional().nullable(),
    durationSeconds: z.number().int().min(5).max(60).default(15),
    clickUrl: httpsUrl,
    privacyPolicyUrl: httpsUrl,
    termsUrl: httpsUrl,
    arconCertificateUrl: httpsUrl.optional().nullable(),
    targetCountries: z
      .array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/))
      .max(250)
      .default([]),
    viewsTarget: z.number().int().min(100).max(100_000_000),
    platforms: z
      .array(z.enum(["web", "android"]))
      .min(1)
      .max(2)
      .default(["web", "android"]),
    acceptTerms: z.literal(true),
  })
  .refine((value) => value.format !== "video" || !!value.videoUrl, {
    message: "A video link is required for a video ad.",
    path: ["videoUrl"],
  });

export type CampaignInput = z.output<typeof campaignInputSchema>;

export const quoteSchema = z.object({
  format: z.enum(["banner", "video"]),
  targetCountries: z
    .array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/))
    .max(250)
    .default([]),
  viewsTarget: z.number().int().min(1).max(100_000_000),
});
