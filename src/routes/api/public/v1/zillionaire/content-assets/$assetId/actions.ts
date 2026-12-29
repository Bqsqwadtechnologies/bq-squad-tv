import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { requireStepUp } from "@/lib/server/zillionaire-access";
import { removeTitleCompletely } from "@/lib/server/storage/remove-title";
import { getPricingConfig } from "@/lib/server/pricing";
import {
  applyTitlePriceOverrides,
  buildTitlePricing,
  parseBasePriceUsdMinor,
} from "@/lib/server/title-pricing";
import { invalidateCatalogCache } from "@/lib/server/catalog-cache";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("block"),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("unpublish"),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("feature"),
    featured: z.boolean(),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("delete"),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("restore"),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("reprocess"),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("move_channel"),
    channelId: z.string().trim().min(1),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("change_age_rating"),
    ageRating: z.enum(["G", "PG", "12", "15", "18"]),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("edit_details"),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(5000),
    tags: z.array(z.string().trim()).default([]),
    category: z.string().trim().min(1),
    ageRating: z.enum(["G", "PG", "12", "15", "18"]),
    posterUrl: z.string().trim().url().optional(),
    subtitlesUrl: z.string().trim().url().optional(),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("takedown"),
    claimant: z.string().trim().min(1).max(200),
    complaintRef: z.string().trim().min(1).max(100),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("set_pricing"),
    pricingMode: z.enum(["free", "per_minute"]),
    /** Price per minute in US cents (up to eight decimals), converted into every region's currency. */
    basePricePerMinuteUsdMinor: z.number().nonnegative().max(5_000).optional(),
    /** Optional fixed local price per minute, by currency, in normal money (e.g. 50 for ₦50). */
    currencyOverrides: z
      .record(z.string().regex(/^[A-Z]{3}$/), z.number().positive().max(10_000_000))
      .default({}),
    /** Optional price per minute for single countries, in normal money of the currency they pay in. */
    countryOverrides: z
      .record(z.string().regex(/^[A-Za-z]{2}$/), z.number().positive().max(10_000_000))
      .default({}),
    /** true = only show the regional prices, don't save. */
    preview: z.boolean().default(false),
    reason: z.string().trim().max(1000).default("Price changed in Zillionaire"),
  }),
  z.object({
    action: z.literal("set_producer_share"),
    /** Percentage of every paid minute that goes to the producer's withdrawable balance. null = use the channel/platform default. */
    producerSharePercent: z.number().min(0).max(100).nullable(),
    reason: z.string().trim().max(1000).default("Producer share changed in Zillionaire"),
  }),
  z.object({
    action: z.literal("hard_delete"),
    confirmName: z.string().trim().min(1),
    reason: z.string().trim().min(5).max(1000),
  }),
]);

export const Route = createFileRoute("/api/public/v1/zillionaire/content-assets/$assetId/actions")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const actor = await requireUser(request);
          const assetId = params.assetId;
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId)) {
            throw new ApiError(400, "ASSET_ID_INVALID", "Invalid asset identifier.");
          }
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, actor, "content");

          const asset = await fs.get(`contentAssets/${assetId}`);
          if (!asset) {
            throw new ApiError(404, "ASSET_NOT_FOUND", "Content asset not found.");
          }

          const body = await parseBody(request, actionSchema);
          const now = new Date().toISOString();
          const auditId = crypto.randomUUID();

          if (body.action === "block") {
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              status: "BLOCKED",
              contentStatus: "blocked",
              blockedAt: now,
              blockedBy: actor.uid,
              blockedReason: body.reason,
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.blocked",
              targetId: assetId,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, status: "BLOCKED" });
          }

          if (body.action === "unpublish") {
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              contentStatus: "unpublished",
              unpublishedAt: now,
              unpublishedBy: actor.uid,
              unpublishReason: body.reason,
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.unpublished",
              targetId: assetId,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, contentStatus: "unpublished" });
          }

          if (body.action === "feature") {
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              featured: body.featured,
              featuredAt: body.featured ? now : null,
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: body.featured ? "content.featured" : "content.unfeatured",
              targetId: assetId,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, featured: body.featured });
          }

          if (body.action === "delete") {
            // Soft delete with 30-day restore window
            const purgeDate = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              status: "DELETED",
              contentStatus: "deleted",
              deletedAt: now,
              deletedBy: actor.uid,
              deleteReason: body.reason,
              scheduledPurgeAt: purgeDate,
              published: false,
              updatedAt: now,
            });
            // Take it out of the processing queue too, so it is never converted or revived.
            const queuedJob = await fs.getDoc("videoTranscodeJobs/" + assetId).catch(() => null);
            if (queuedJob && !["completed", "cancelled"].includes(String(queuedJob["status"]))) {
              await fs
                .patchDoc("videoTranscodeJobs/" + assetId, {
                  status: "cancelled",
                  workerStatus: "cancelled",
                  claimToken: null,
                  leaseExpiresAt: null,
                  lastErrorCode: "TITLE_REMOVED",
                  updatedAt: now,
                })
                .catch(() => undefined);
            }
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.soft_deleted",
              targetId: assetId,
              scheduledPurgeAt: purgeDate,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, status: "DELETED", scheduledPurgeAt: purgeDate });
          }

          if (body.action === "restore") {
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              status: "ready",
              contentStatus: "unpublished",
              deletedAt: null,
              deletedBy: null,
              scheduledPurgeAt: null,
              restoredAt: now,
              restoreReason: body.reason,
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.restored",
              targetId: assetId,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, status: "ready" });
          }

          if (body.action === "reprocess") {
            const jobId = crypto.randomUUID();
            await fs.set(`videoTranscodeJobs/${jobId}`, {
              assetId,
              requestedBy: actor.uid,
              reason: body.reason,
              status: "QUEUED",
              createdAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.reprocess_enqueued",
              targetId: assetId,
              jobId,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, jobId });
          }

          if (body.action === "move_channel") {
            const previousChannel = asset["channelId"];
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              channelId: body.channelId,
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.moved_channel",
              targetId: assetId,
              previousChannel,
              newChannel: body.channelId,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, channelId: body.channelId });
          }

          if (body.action === "set_pricing") {
            // Change a title's price at any time, even while it is live. People already
            // watching pay the new price from their next billed second.
            const config = await getPricingConfig(fs);
            const pricing =
              body.pricingMode === "free"
                ? buildTitlePricing("free", 0, config)
                : buildTitlePricing(
                    "per_minute",
                    parseBasePriceUsdMinor(body.basePricePerMinuteUsdMinor),
                    config,
                  );
            const { currencyOverridesMinor, countryOverridesMinor } = applyTitlePriceOverrides(
              pricing,
              body.currencyOverrides,
              body.countryOverrides,
            );
            // Regions the title is approved to be watched in.
            const availability =
              asset["regionAvailability"] && typeof asset["regionAvailability"] === "object"
                ? (asset["regionAvailability"] as { mode?: string; countries?: unknown })
                : null;
            const availableCountries =
              availability?.mode === "WHITELIST" && Array.isArray(availability.countries)
                ? (availability.countries as unknown[]).map((c) => String(c).toUpperCase())
                : null;
            const blockedCountries =
              availability?.mode === "BLACKLIST" && Array.isArray(availability.countries)
                ? new Set((availability.countries as unknown[]).map((c) => String(c).toUpperCase()))
                : null;
            const regions = pricing.regions
              .map((region) => ({
                ...region,
                countries: region.countries.filter(
                  (country) =>
                    (!availableCountries || availableCountries.includes(country)) &&
                    !blockedCountries?.has(country),
                ),
              }))
              .filter(
                (region) =>
                  (!availableCountries && !blockedCountries) || region.countries.length > 0,
              );
            if (body.preview) {
              return Response.json({
                preview: true,
                pricingMode: pricing.pricingMode,
                regions,
                countries: pricing.countries.filter(
                  (entry) =>
                    (!availableCountries || availableCountries.includes(entry.country)) &&
                    !blockedCountries?.has(entry.country),
                ),
                availability: availableCountries
                  ? "selected"
                  : blockedCountries
                    ? "except"
                    : "worldwide",
              });
            }
            const viewerCurrency =
              typeof asset["currency"] === "string" ? (asset["currency"] as string) : "USD";
            const update = {
              pricingMode: pricing.pricingMode,
              pricingRule: pricing.pricingMode === "free" ? "exempt" : "custom",
              isFree: pricing.pricingMode === "free",
              basePricePerMinuteUsdMinor: pricing.basePricePerMinuteUsdMinor,
              ratePerMinuteByCurrency: pricing.ratePerMinuteByCurrency,
              ratePerMinuteByCountry: pricing.ratePerMinuteByCountry,
              ratePerMinuteMinor:
                pricing.ratePerMinuteByCurrency[viewerCurrency] ??
                pricing.ratePerMinuteByCurrency["USD"] ??
                0,
              pricePerMinuteMinor: pricing.basePricePerMinuteUsdMinor,
              // Hand-set prices in the smallest unit (may be fractional), by currency and by country.
              currencyPriceOverrides: currencyOverridesMinor,
              countryPricingOverrides: countryOverridesMinor,
              pricingSetAt: now,
              pricingSetBy: actor.uid,
              updatedAt: now,
            };
            await fs.set(`contentAssets/${assetId}`, { ...asset, ...update });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.price_changed",
              targetId: assetId,
              before: {
                pricingMode: asset["pricingMode"] ?? null,
                basePricePerMinuteUsdMinor: asset["basePricePerMinuteUsdMinor"] ?? null,
              },
              after: {
                pricingMode: update.pricingMode,
                basePricePerMinuteUsdMinor: update.basePricePerMinuteUsdMinor,
                currencyPriceOverrides: currencyOverridesMinor,
                countryPricingOverrides: countryOverridesMinor,
              },
              reason: body.reason,
              createdAt: now,
            });
            invalidateCatalogCache();
            return Response.json({ success: true, pricingMode: pricing.pricingMode, regions });
          }

          if (body.action === "set_producer_share") {
            // Applies to viewing sessions that start after the change; the split of each
            // billed minute is credited to the producer's withdrawable balance.
            const producerShareBps =
              body.producerSharePercent === null
                ? null
                : Math.round(body.producerSharePercent * 100);
            await fs.patchDoc(`contentAssets/${assetId}`, {
              producerShareBps,
              producerSharePercent: producerShareBps === null ? null : producerShareBps / 100,
              producerShareSetAt: now,
              producerShareSetBy: actor.uid,
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.producer_share_changed",
              targetId: assetId,
              before: { producerShareBps: asset["producerShareBps"] ?? null },
              after: { producerShareBps },
              reason: body.reason,
              createdAt: now,
            });
            // Tell the producer: the new share applies to viewing that starts after this change.
            const shareOwnerUid = typeof asset["ownerUid"] === "string" ? asset["ownerUid"] : "";
            if (shareOwnerUid && shareOwnerUid !== actor.uid) {
              const notificationId = crypto.randomUUID().replace(/-/g, "");
              const titleName = typeof asset["title"] === "string" ? asset["title"] : "your title";
              await fs
                .setDoc(`users/${shareOwnerUid}/notifications/${notificationId}`, {
                  notificationId,
                  title: `Revenue share updated for "${titleName}"`,
                  body:
                    producerShareBps === null
                      ? `"${titleName}" now uses the standard producer share. The change applies to viewing from now on; earnings already made are not affected.`
                      : `Your share for "${titleName}" is now ${producerShareBps / 100}% of every paid minute watched. The change applies to viewing from now on; earnings already made are not affected.`,
                  deepLink: "/producer#earnings",
                  read: false,
                  deliveryStatus: "queued",
                  createdAt: now,
                  targetType: "content_asset",
                  targetId: assetId,
                })
                .catch(() => null);
            }
            invalidateCatalogCache();
            return Response.json({ success: true, producerShareBps });
          }

          if (body.action === "change_age_rating") {
            const previousRating = asset["ageRating"];
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              ageRating: body.ageRating,
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.change_age_rating",
              targetId: assetId,
              previousRating,
              newRating: body.ageRating,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, ageRating: body.ageRating });
          }

          if (body.action === "edit_details") {
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              title: body.title,
              description: body.description,
              tags: body.tags,
              category: body.category,
              ageRating: body.ageRating,
              posterUrl: body.posterUrl || asset["posterUrl"],
              subtitlesUrl: body.subtitlesUrl || asset["subtitlesUrl"],
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.details_edited",
              targetId: assetId,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true });
          }

          if (body.action === "takedown") {
            await fs.set(`contentAssets/${assetId}`, {
              ...asset,
              status: "BLOCKED",
              contentStatus: "takedown",
              takedownNotice: {
                claimant: body.claimant,
                complaintRef: body.complaintRef,
                reason: body.reason,
                filedAt: now,
              },
              updatedAt: now,
            });
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.copyright_takedown",
              targetId: assetId,
              claimant: body.claimant,
              complaintRef: body.complaintRef,
              reason: body.reason,
              createdAt: now,
            });
            return Response.json({ success: true, status: "TAKEDOWN" });
          }

          if (body.action === "hard_delete") {
            // Irreversible deletion requires the owner's short-lived MFA-backed grant.
            requireStepUp(request, actor.uid, "permanent_delete");
            const assetTitle = String(asset["title"] || asset["name"] || assetId);
            if (
              body.confirmName.trim().toLowerCase() !== assetTitle.trim().toLowerCase() &&
              body.confirmName.trim() !== assetId
            ) {
              throw new ApiError(
                400,
                "CONFIRMATION_MISMATCH",
                `Confirmation string must match asset title ("${assetTitle}") or asset ID.`,
              );
            }

            // Inspect downstream dependencies
            const [promos, heroSlots, channels] = await Promise.all([
              fs
                .query("trendingPromotions", {
                  filters: [{ field: "targetId", op: "EQUAL", value: assetId }],
                  limit: 20,
                })
                .catch(() => []),
              fs
                .query("heroSlots", {
                  filters: [{ field: "targetId", op: "EQUAL", value: assetId }],
                  limit: 20,
                })
                .catch(() => []),
              fs
                .query("liveChannels", {
                  filters: [{ field: "featuredAssetId", op: "EQUAL", value: assetId }],
                  limit: 20,
                })
                .catch(() => []),
            ]);

            const downstreamImpact = {
              activePromotions: promos.length,
              heroSlots: heroSlots.length,
              channelsReferenced: channels.length,
            };

            // Remove its stored files (source, stream files, artwork, rights evidence) and every
            // listing that points at it, not just the catalogue record.
            const purge = await removeTitleCompletely(fs, assetId, asset);

            // Audit hard delete with impact assessment
            await fs.set(`auditLog/${auditId}`, {
              actorUid: actor.uid,
              action: "content.hard_deleted",
              targetId: assetId,
              assetTitle,
              downstreamImpact,
              objectsDeleted: purge.objectsDeleted,
              bytesFreed: purge.bytesFreed,
              storageErrorCount: purge.errors.length,
              reason: body.reason,
              createdAt: now,
            });

            return Response.json({
              success: true,
              purged: true,
              assetId,
              downstreamImpact,
              objectsDeleted: purge.objectsDeleted,
              bytesFreed: purge.bytesFreed,
              storageWarnings: purge.errors.slice(0, 5),
              message: "The video, its stored files and its listings were permanently removed.",
            });
          }

          throw new ApiError(400, "INVALID_ACTION", "Unrecognised action.");
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
