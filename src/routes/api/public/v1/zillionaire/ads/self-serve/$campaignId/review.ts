import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { AD_RATINGS, readAdRating, storedAdRating } from "@/lib/ad-rating";
import {
  closeCampaignWithRefund,
  NIGERIA,
  publicCampaignView,
  type LockedPrices,
} from "@/lib/server/self-serve-ads";

const placementValues = ["home_banner", "web_banner", "app_banner", "interstitial"] as const;
const countryList = z
  .array(
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/),
  )
  .max(250);

const schema = z.object({
  action: z.enum(["approve", "reject", "pause", "resume", "stop", "update"]),
  note: z.string().trim().max(500).optional().nullable(),
  /** Countries chosen by the admin when approving. Must be inside what the advertiser paid for. */
  territoryCodes: z
    .array(
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{2}$/),
    )
    .max(250)
    .optional(),
  placements: z.array(z.enum(placementValues)).min(1).max(placementValues.length).optional(),
  /** Who sees the ad: everybody, only signed-in viewers, or only signed-out visitors. */
  audience: z.enum(["everyone", "signed_in", "signed_out"]).optional(),
  /** Countries where this ad is switched off for now (can be switched back on). */
  pausedCountries: countryList.optional(),
  /** The Zillionaire's age rating after watching the ad: "all" or "18" (18+ viewers only). */
  ageRating: z.enum(AD_RATINGS).optional(),
  /** Change how many days the ad runs from approval. */
  durationDays: z.number().int().min(1).max(365).optional(),
});

export const Route = createFileRoute(
  "/api/public/v1/zillionaire/ads/self-serve/$campaignId/review",
)({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "ads");
          if (!/^ss_[A-Za-z0-9]{1,40}$/.test(params.campaignId)) {
            throw new ApiError(400, "AD_ID_INVALID", "The campaign identifier is invalid.");
          }
          const body = await parseBody(request, schema);
          const path = `adCampaigns/${params.campaignId}`;
          const before = await fs.getDoc(path);
          if (!before || before["selfServe"] !== true) {
            throw new ApiError(404, "AD_NOT_FOUND", "This campaign was not found.");
          }
          const status = String(before["status"]);
          const now = new Date().toISOString();

          if (body.action === "reject" || body.action === "stop") {
            if (body.action === "reject" && !body.note) {
              throw new ApiError(
                400,
                "AD_REVIEW_NOTE_REQUIRED",
                "Tell the advertiser why the ad was rejected.",
              );
            }
            await closeCampaignWithRefund(
              fs,
              params.campaignId,
              body.action === "reject" ? "REJECTED" : "STOPPED",
              { uid: user.uid, note: body.note ?? null },
              body.action === "reject"
                ? ["PENDING_REVIEW", "AWAITING_FUNDS"]
                : ["ACTIVE", "PAUSED", "PENDING_REVIEW", "AWAITING_FUNDS"],
            );
          } else {
            const allowed: Record<string, string[]> = {
              approve: ["PENDING_REVIEW"],
              pause: ["ACTIVE"],
              resume: ["PAUSED"],
              update: ["PENDING_REVIEW", "ACTIVE", "PAUSED"],
            };
            if (!allowed[body.action]?.includes(status)) {
              throw new ApiError(
                409,
                "AD_STATUS_CONFLICT",
                `A ${status.toLowerCase()} campaign cannot be ${body.action}d.`,
              );
            }
            const patch: Record<string, unknown> = {
              status:
                body.action === "update" ? status : body.action === "pause" ? "PAUSED" : "ACTIVE",
              updatedAt: now,
              ...(body.note ? { reviewNote: body.note } : {}),
            };
            if (body.action === "approve") {
              // Advertisers must have a verified ads account first; producers promoting
              // their own approved title are already known to BQ SQWAD.
              const account = await fs.getDoc(`adAccounts/${String(before["advertiserUid"])}`);
              if (before["format"] !== "promo" && account?.["status"] !== "VERIFIED") {
                throw new ApiError(
                  409,
                  "AD_ACCOUNT_NOT_VERIFIED",
                  "Verify this advertiser's business (website, terms and documents) before approving the ad.",
                );
              }
              const days =
                body.durationDays ??
                (typeof before["durationDays"] === "number" ? before["durationDays"] : 30);
              patch["approvedAt"] = now;
              patch["approvedBy"] = user.uid;
              patch["endsAt"] = new Date(Date.now() + days * 86_400_000).toISOString();
              patch["durationDays"] = days;
            } else if (body.durationDays && before["approvedAt"]) {
              patch["durationDays"] = body.durationDays;
              patch["endsAt"] = new Date(
                Date.parse(String(before["approvedAt"])) + body.durationDays * 86_400_000,
              ).toISOString();
            }
            if (body.audience) patch["audience"] = body.audience;
            if (body.ageRating) {
              patch["ageRating"] = storedAdRating(body.ageRating);
              patch["adultOnly"] = false;
              patch["ageRatingReviewedBy"] = user.uid;
              patch["ageRatingReviewedAt"] = now;
              if (before["advertiserAgeRating"] === undefined) {
                patch["advertiserAgeRating"] = readAdRating(before["ageRating"]);
              }
            }
            if (body.pausedCountries) patch["pausedCountries"] = [...new Set(body.pausedCountries)];
            // Countries the advertiser paid for, kept from the first approval so the admin can
            // widen or narrow the countries again while the ad is live.
            const paidFor = Array.isArray(before["paidTerritoryCodes"])
              ? (before["paidTerritoryCodes"] as string[])
              : Array.isArray(before["territoryCodes"])
                ? (before["territoryCodes"] as string[])
                : [];
            if (!Array.isArray(before["paidTerritoryCodes"])) patch["paidTerritoryCodes"] = paidFor;
            // Producer promotions are not normal ads and need no ARCON certificate: drop the
            // Nigeria block older promotions were saved with.
            if (
              before["format"] === "promo" &&
              Array.isArray(before["excludedTerritoryCodes"]) &&
              (before["excludedTerritoryCodes"] as unknown[]).length > 0
            ) {
              patch["excludedTerritoryCodes"] = [];
            }
            if (body.territoryCodes) {
              const locked = before["lockedPrices"] as LockedPrices | undefined;
              const chosen = [...new Set(body.territoryCodes)];
              if (paidFor.length > 0 && chosen.some((code) => !paidFor.includes(code))) {
                throw new ApiError(
                  400,
                  "AD_COUNTRY_NOT_PAID",
                  "Pick only countries the advertiser paid for.",
                );
              }
              if (paidFor.length > 0 && chosen.length === 0) {
                throw new ApiError(400, "AD_COUNTRY_REQUIRED", "Pick at least one country.");
              }
              const excluded = Array.isArray(before["excludedTerritoryCodes"])
                ? (before["excludedTerritoryCodes"] as string[])
                : [];
              if (
                before["format"] !== "promo" &&
                chosen.includes(NIGERIA) &&
                (excluded.includes(NIGERIA) ||
                  !before["arconCertificateUrl"] ||
                  !before["arconCertificateNumber"])
              ) {
                throw new ApiError(
                  400,
                  "ARCON_CERTIFICATE_REQUIRED",
                  "This ad has no ARCON certificate, so it cannot show in Nigeria.",
                );
              }
              if (paidFor.length === 0 && chosen.length > 0 && locked && locked.defaultMicro > 0) {
                // Worldwide campaign narrowed by the admin: unlisted countries use the locked default price.
                const perCountryMicro = { ...locked.perCountryMicro };
                for (const code of chosen) perCountryMicro[code] ??= locked.defaultMicro;
                patch["lockedPrices"] = { ...locked, perCountryMicro };
              }
              patch["territoryCodes"] = chosen;
            }
            if (body.placements) {
              const isVideo = before["format"] === "video";
              const fits = body.placements.every(
                (p) => !isVideo || p === "interstitial" || p === "home_banner",
              );
              if (!fits) {
                throw new ApiError(
                  400,
                  "AD_PLACEMENT_FORMAT",
                  "Video ads go in the pop-up or the home page banner.",
                );
              }
              patch["placements"] = body.placements;
            }
            await fs.patchDoc(path, patch);
          }
          const after = await fs.getDoc(path);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            actorEmail: user.email,
            action: `ads.self_serve.${body.action}`,
            targetType: "adCampaign",
            targetId: params.campaignId,
            reason: body.note || `Advertiser campaign ${body.action}`,
            before: { status },
            after: { status: after?.["status"] ?? null },
          });
          return Response.json({
            campaign: after ? publicCampaignView({ ...after, __id: params.campaignId }) : null,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
