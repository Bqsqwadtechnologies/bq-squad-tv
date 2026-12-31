import { createFileRoute } from "@tanstack/react-router";
import { adCtaLabel } from "@/lib/ad-cta";
import { readAdRating, storedAdRating, type AdRating } from "@/lib/ad-rating";
import { ApiError, encodeFields, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { upsertAdAccount } from "@/lib/server/ads-account";
import {
  budgetHoldMinor,
  isCountryOpenForAds,
  lockCampaignPrices,
  NIGERIA,
  publicCampaignView,
  reserveCampaignBudget,
  type PlacementSlot,
} from "@/lib/server/self-serve-ads";
import { campaignInputSchema } from "./-campaign-input";
import { hasTrailer, trailerAbsoluteUrl } from "@/lib/server/trailers";
import { advertiserContext } from "./-context";

// Ads and promotions show inside the page, sliding between each other. Nothing pops up
// over the screen when the website or the app opens.
const PLACEMENTS: Record<"banner" | "video" | "promo", PlacementSlot[]> = {
  banner: ["home_banner", "web_banner", "app_banner"],
  video: ["home_banner", "web_banner", "app_banner"],
  promo: ["home_banner", "web_banner", "app_banner"],
};

function isApprovedTitle(asset: Record<string, unknown>): boolean {
  const status = String(asset["status"] ?? asset["contentStatus"] ?? "");
  if (asset["hardDeleted"] === true || asset["deletedAt"] || asset["removedAt"]) return false;
  return status === "ready" || status === "published" || status === "ACTIVE";
}

export const Route = createFileRoute("/api/public/v1/advertise/campaigns")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const [rows, context] = await Promise.all([
            fs.query("adCampaigns", {
              filters: [{ field: "advertiserUid", op: "EQUAL", value: user.uid }],
              limit: 200,
            }),
            advertiserContext(fs, user.uid, request),
          ]);
          const campaigns = rows
            .filter((row) => row["selfServe"] === true)
            .map(publicCampaignView)
            .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
          return Response.json({
            campaigns,
            account: context.account,
            currency: context.currency,
            minDepositMinor: context.minDepositMinor,
            // Kept for older screens: the money that pays for ads is the ads account balance.
            wallet: {
              balanceMinor: context.account?.balanceMinor ?? 0,
              currency: context.currency,
            },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          if (!user.emailVerified) {
            throw new ApiError(403, "EMAIL_NOT_VERIFIED", "Verify your email before placing ads.");
          }
          const body = await parseBody(request, campaignInputSchema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "advertise-create:" + user.uid, {
            limit: 10,
            windowMs: 3_600_000,
          });
          const context = await advertiserContext(fs, user.uid, request);
          const { prices } = context;

          // 1. Advertisers open their ads account first (business details on the Ads account
          //    tab). Ads can only be created once BQ SQWAD has approved that account.
          //    Producers promoting their own approved title use their producer account.
          if (context.account?.status === "SUSPENDED") {
            throw new ApiError(
              403,
              "AD_ACCOUNT_BLOCKED",
              "Your ads account is suspended. Contact BQ SQWAD support.",
            );
          }
          if (body.format !== "promo") {
            if (!context.account || !context.account.business) {
              throw new ApiError(
                403,
                "AD_ACCOUNT_REQUIRED",
                "Open your ads account first: add your business details on the Ads account tab. You can create ads once BQ SQWAD approves it.",
              );
            }
            if (context.account.status === "REJECTED") {
              throw new ApiError(
                403,
                "AD_ACCOUNT_REJECTED",
                "Your ads account was not approved. Update your business details on the Ads account tab and send them again.",
              );
            }
            if (context.account.status !== "VERIFIED") {
              throw new ApiError(
                403,
                "AD_ACCOUNT_NOT_APPROVED",
                "Your ads account is still being checked by BQ SQWAD. You can create ads as soon as it is approved.",
              );
            }
          } else if (!context.account) {
            await upsertAdAccount(fs, {
              uid: user.uid,
              email: user.email ?? null,
              country: context.country,
              currency: context.currency,
              business: null,
              kind: "producer",
            });
          }

          // 2. Views and countries.
          if (body.viewsTarget < prices.minViews) {
            throw new ApiError(
              400,
              "AD_VIEWS_TOO_LOW",
              `The smallest ad is ${prices.minViews.toLocaleString()} views.`,
            );
          }
          if (body.durationDays > prices.maxDurationDays) {
            throw new ApiError(
              400,
              "AD_DURATION_TOO_LONG",
              `An ad can run for at most ${prices.maxDurationDays} days.`,
            );
          }
          const targets = [...new Set(body.targetCountries)];
          const closed = targets.filter((code) => !isCountryOpenForAds(prices, code));
          if (closed.length) {
            throw new ApiError(
              400,
              "AD_COUNTRY_CLOSED",
              `Ads are not open in: ${closed.join(", ")}. Remove them to continue.`,
            );
          }
          const hasArcon = !!body.arconCertificateUrl && !!body.arconCertificateNumber;
          // ARCON applies to normal ads only. A producer promoting their own title on BQ SQWAD
          // TV is not a normal ad, so it shows in Nigeria without a certificate.
          const isPromotion = body.format === "promo";
          if (targets.includes(NIGERIA) && !hasArcon && !isPromotion) {
            throw new ApiError(
              400,
              "ARCON_CERTIFICATE_REQUIRED",
              "Ads shown in Nigeria need an ARCON approval certificate. Add the certificate number and link, or remove Nigeria.",
            );
          }
          // Worldwide ads without an ARCON certificate never show in Nigeria.
          const excluded = targets.length === 0 && !hasArcon && !isPromotion ? [NIGERIA] : [];

          // 3. Producer promotions use the producer's own approved title and its share link.
          let creativeUrl = body.creativeUrl ?? null;
          let clickUrl = body.clickUrl ?? null;
          let assetTitle: string | null = null;
          let promoVideoUrl: string | null = null;
          let rating: AdRating = body.ageRating;
          if (body.format === "promo") {
            const asset = await fs.getDoc(`contentAssets/${body.assetId}`);
            if (!asset || asset["ownerUid"] !== user.uid) {
              throw new ApiError(
                404,
                "TITLE_NOT_FOUND",
                "This title was not found in your producer account.",
              );
            }
            if (!isApprovedTitle(asset)) {
              throw new ApiError(
                409,
                "TITLE_NOT_APPROVED",
                "Only approved titles can be promoted.",
              );
            }
            creativeUrl =
              creativeUrl ||
              (asset["backdropUrl"] as string) ||
              (asset["posterUrl"] as string) ||
              null;
            if (!creativeUrl) {
              throw new ApiError(
                400,
                "AD_IMAGE_REQUIRED",
                "Add a poster image link for this promotion.",
              );
            }
            clickUrl = new URL(
              `/content/${encodeURIComponent(String(body.assetId))}`,
              request.url,
            ).toString();
            assetTitle = typeof asset["title"] === "string" ? asset["title"] : null;
            // Promoting an 18+ title makes the promotion 18+ too.
            if (asset["adultOnly"] === true || readAdRating(asset["ageRating"]) === "18") {
              rating = "18";
            }
            // A video promotion plays the trailer the producer uploaded with the title.
            if (body.promoStyle === "video") {
              if (!hasTrailer(asset)) {
                throw new ApiError(
                  400,
                  "TRAILER_REQUIRED",
                  "Upload a trailer for this title first to promote it as a video, or choose a banner.",
                );
              }
              promoVideoUrl = trailerAbsoluteUrl(String(body.assetId), request);
            }
          }

          // 4. Price lock in the ads-account currency.
          const accountDoc = await fs.getDoc(`adAccounts/${user.uid}`);
          const currency =
            typeof accountDoc?.["currency"] === "string"
              ? (accountDoc["currency"] as string)
              : context.currency;
          const locked = await lockCampaignPrices(fs, prices, body.format, targets, currency);
          if (excluded.length) delete locked.perCountryMicro[NIGERIA];
          const requiredMinor = budgetHoldMinor(locked, body.viewsTarget);
          if (requiredMinor <= 0) {
            throw new ApiError(
              400,
              "AD_PRICE_MISSING",
              "Prices for these countries are not set yet.",
            );
          }

          const id = "ss_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20);
          const now = new Date().toISOString();
          const campaign = {
            selfServe: true,
            campaignId: id,
            title: body.title,
            advertiserName: body.advertiserName,
            advertiserUid: user.uid,
            advertiserEmail: user.email ?? null,
            format: body.format,
            category: body.format === "promo" ? "entertainment" : body.category,
            ageRating: storedAdRating(rating),
            advertiserAgeRating: rating,
            adultOnly: false,
            creativeUrl,
            videoUrl:
              body.format === "video"
                ? (body.videoUrl ?? null)
                : body.format === "promo"
                  ? promoVideoUrl
                  : null,
            promoStyle: body.format === "promo" ? body.promoStyle : null,
            durationSeconds: body.durationSeconds,
            skipAfterSeconds: 5,
            clickUrl,
            ctaLabel: adCtaLabel(body.ctaLabel, body.format),
            privacyPolicyUrl: body.privacyPolicyUrl ?? null,
            termsUrl: body.termsUrl ?? null,
            arconCertificateUrl: body.arconCertificateUrl ?? null,
            arconCertificateNumber: body.arconCertificateNumber ?? null,
            assetId: body.format === "promo" ? body.assetId : null,
            assetTitle,
            territoryCodes: targets,
            excludedTerritoryCodes: excluded,
            pausedCountries: [],
            platforms: body.platforms,
            placements: PLACEMENTS[body.format],
            audience: "everyone",
            status: "AWAITING_FUNDS",
            viewsTarget: body.viewsTarget,
            durationDays: body.durationDays,
            endsAt: null,
            chargedViews: 0,
            impressions: 0,
            clicks: 0,
            viewsByCountry: {},
            clicksByCountry: {},
            spentByCountryMicro: {},
            spentMicro: 0,
            currency,
            budgetRequiredMinor: requiredMinor,
            budgetHeldMinor: 0,
            refundedMinor: 0,
            lockedPrices: locked,
            createdAt: now,
            updatedAt: now,
          };
          await fs.commit([
            {
              update: { name: fs.docName(`adCampaigns/${id}`), fields: encodeFields(campaign) },
              currentDocument: { exists: false },
            },
          ]);

          // 5. Reserve the money now if the ads account has enough; otherwise it waits for a deposit.
          let submitted = false;
          try {
            await reserveCampaignBudget(fs, id, user.uid);
            submitted = true;
          } catch (error) {
            if (!(error instanceof ApiError && error.code === "INSUFFICIENT_FUNDS")) throw error;
          }
          const saved = await fs.getDoc(`adCampaigns/${id}`);
          return Response.json(
            {
              campaign: saved ? publicCampaignView({ ...saved, __id: id }) : { id },
              submitted,
              needsDepositMinor: submitted
                ? 0
                : Math.max(0, requiredMinor - ((accountDoc?.["balanceMinor"] as number) ?? 0)),
            },
            { status: 201 },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
