import { hasTrailer } from "@/lib/server/trailers";
import { createFileRoute } from "@tanstack/react-router";
import { currencyForCountry, minorUnitDigits } from "@/lib/server/currency";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";

const bulkActionSchema = z.object({
  action: z.enum([
    "bulk_block",
    "bulk_unpublish",
    "bulk_delete",
    "bulk_feature",
    "bulk_change_category",
    "bulk_change_age_rating",
  ]),
  assetIds: z.array(z.string().trim().min(1)).min(1).max(100),
  reason: z.string().trim().min(3).max(1000),
  category: z.string().trim().optional(),
  ageRating: z.enum(["G", "PG", "12", "15", "18"]).optional(),
  featured: z.boolean().optional(),
});

function hasAgreement(a: Record<string, unknown>): boolean {
  const ag = a["agreement"];
  return Boolean(ag && typeof ag === "object" && (ag as Record<string, unknown>)["agreementId"]);
}

export const Route = createFileRoute("/api/public/v1/zillionaire/content-assets/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const actor = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, actor, "content");

          const url = new URL(request.url);
          const query = url.searchParams.get("q")?.toLowerCase().trim();
          const channelFilter = url.searchParams.get("channelId")?.trim();
          const statusFilter = url.searchParams.get("status")?.trim();

          const allAssets = await fs.query("contentAssets", {
            orderByField: "createdAt",
            descending: true,
            limit: 200,
          });
          let filtered = allAssets;

          if (channelFilter) {
            filtered = filtered.filter((a) => a["channelId"] === channelFilter);
          }

          if (statusFilter && statusFilter !== "ALL") {
            if (statusFilter === "BLOCKED") {
              filtered = filtered.filter((a) => a["status"] === "BLOCKED");
            } else if (statusFilter === "DELETED") {
              filtered = filtered.filter((a) => a["status"] === "DELETED" || a["deletedAt"]);
            } else if (statusFilter === "PUBLISHED") {
              filtered = filtered.filter(
                (a) =>
                  a["contentStatus"] === "published" &&
                  a["status"] !== "BLOCKED" &&
                  a["status"] !== "DELETED",
              );
            } else if (statusFilter === "UNPUBLISHED") {
              filtered = filtered.filter(
                (a) =>
                  a["contentStatus"] !== "published" &&
                  a["status"] !== "BLOCKED" &&
                  a["status"] !== "DELETED",
              );
            } else if (statusFilter === "FEATURED") {
              filtered = filtered.filter((a) => Boolean(a["featured"]));
            } else if (statusFilter === "NO_TRAILER") {
              filtered = filtered.filter((a) => !hasTrailer(a) && !a["deletedAt"]);
            } else if (statusFilter === "NO_AGREEMENT") {
              filtered = filtered.filter(
                (a) =>
                  typeof a["producerUid"] === "string" &&
                  a["producerUid"] !== "" &&
                  !hasAgreement(a) &&
                  !a["deletedAt"],
              );
            }
          }

          if (query) {
            filtered = filtered.filter(
              (a) =>
                (a["title"] as string)?.toLowerCase().includes(query) ||
                (a["description"] as string)?.toLowerCase().includes(query) ||
                (a["channelId"] as string)?.toLowerCase().includes(query) ||
                (a["category"] as string)?.toLowerCase().includes(query) ||
                (a["id"] as string)?.toLowerCase().includes(query) ||
                (a["__id"] as string)?.toLowerCase().includes(query),
            );
          }

          return Response.json({
            assets: filtered.map((a) => {
              const license = (a["license"] as Record<string, unknown>) || {};
              const storage = (a["storage"] as Record<string, unknown>) || {};
              return {
                id: a.__id || a["id"],
                title: a["title"] || "Untitled Video",
                description: a["description"] || "",
                channelId: a["channelId"] || "platform",
                category: a["category"] || "general",
                ageRating: a["ageRating"] || "PG",
                ownershipDeclaration: a["ownershipDeclaration"] === true,
                copyrightDeclaration: a["copyrightDeclaration"] === true,
                posterUrl: a["posterUrl"] || a["thumbnailUrl"] || null,
                masterPlaylistUrl: a["masterPlaylistUrl"] || null,
                status: a["status"] || "ready",
                contentStatus: a["contentStatus"] || "unpublished",
                contentType: a["contentType"] || a["mediaType"] || null,
                releaseDate: a["releaseDate"] || null,
                scheduledAt: a["scheduledAt"] || null,
                premiereDate: a["premiereDate"] || null,
                publishAt: a["publishAt"] || null,
                producerName: a["producerName"] || a["studioName"] || null,
                episodeNumber: typeof a["episodeNumber"] === "number" ? a["episodeNumber"] : null,
                viewsCount: Number(a["viewsCount"] || 0),
                totalWatchMinutes: Math.round(Number(a["totalWatchSeconds"] || 0) / 60),
                ratingAverage: Number(a["ratingAverage"] || 0),
                ratingCount: Number(a["ratingCount"] || 0),
                commentsCount: Number(a["commentsCount"] || 0),
                featured: Boolean(a["featured"]),
                hasTrailer: hasTrailer(a),
                agreementStatus: hasAgreement(a)
                  ? "signed"
                  : typeof a["producerUid"] === "string" && a["producerUid"] !== ""
                    ? "missing"
                    : "not_needed",
                pricingMode:
                  a["pricingMode"] === "free" || a["isFree"] === true ? "free" : "per_minute",
                producerShareBps:
                  typeof a["producerShareBps"] === "number" ? a["producerShareBps"] : null,
                basePricePerMinuteUsdMinor:
                  typeof a["basePricePerMinuteUsdMinor"] === "number"
                    ? a["basePricePerMinuteUsdMinor"]
                    : null,
                // Local prices set by hand, in normal money (e.g. 50 for ₦50).
                currencyPriceOverrides: Object.fromEntries(
                  Object.entries(
                    (a["currencyPriceOverrides"] as Record<string, number> | undefined) || {},
                  ).flatMap(([currency, minor]) => {
                    try {
                      return [[currency, minor / 10 ** minorUnitDigits(currency)]];
                    } catch {
                      return [];
                    }
                  }),
                ),
                // Hand-set prices for single countries, in normal money of the currency they pay in.
                countryPriceOverrides: Object.fromEntries(
                  Object.entries(
                    (a["countryPricingOverrides"] as Record<string, number> | undefined) || {},
                  ).flatMap(([country, minor]) => {
                    try {
                      if (typeof minor !== "number") return [];
                      const currency = currencyForCountry(country);
                      return [[country, minor / 10 ** minorUnitDigits(currency)]];
                    } catch {
                      return [];
                    }
                  }),
                ),
                storageLocation:
                  (storage["primaryRegion"] as string) ||
                  (a["storagePool"] as string) ||
                  "Backblaze B2 (EU/AF)",
                rightsStatus:
                  (license["status"] as string) ||
                  (license["verificationStatus"] as string) ||
                  "unverified",
                deletedAt: a["deletedAt"] || null,
                blockedReason: a["blockedReason"] || null,
                createdAt: a["createdAt"] || null,
                updatedAt: a["updatedAt"] || null,
              };
            }),
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const actor = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, actor, "content");

          const body = await parseBody(request, bulkActionSchema);
          const now = new Date().toISOString();
          const auditId = crypto.randomUUID();

          let count = 0;
          for (const id of body.assetIds) {
            const asset = await fs.get(`contentAssets/${id}`);
            if (!asset) continue;

            const updates: Record<string, unknown> = { updatedAt: now };

            if (body.action === "bulk_block") {
              updates["status"] = "BLOCKED";
              updates["blockedAt"] = now;
              updates["blockedBy"] = actor.uid;
              updates["blockedReason"] = body.reason;
            } else if (body.action === "bulk_unpublish") {
              updates["contentStatus"] = "unpublished";
              updates["unpublishedAt"] = now;
              updates["unpublishReason"] = body.reason;
            } else if (body.action === "bulk_delete") {
              updates["status"] = "DELETED";
              updates["contentStatus"] = "deleted";
              updates["deletedAt"] = now;
              updates["deletedBy"] = actor.uid;
              updates["deleteReason"] = body.reason;
              updates["scheduledPurgeAt"] = new Date(
                Date.now() + 30 * 24 * 60 * 60 * 1000,
              ).toISOString();
            } else if (body.action === "bulk_feature") {
              updates["featured"] = body.featured !== false;
              updates["featuredAt"] = body.featured === false ? null : now;
              updates["featuredBy"] = body.featured === false ? null : actor.uid;
            } else if (body.action === "bulk_change_category" && body.category) {
              updates["category"] = body.category;
            } else if (body.action === "bulk_change_age_rating" && body.ageRating) {
              updates["ageRating"] = body.ageRating;
            }

            await fs.set(`contentAssets/${id}`, { ...asset, ...updates });
            count++;
          }

          await fs.set(`auditLog/${auditId}`, {
            actorUid: actor.uid,
            action: `content.${body.action}`,
            targetCount: count,
            assetIds: body.assetIds,
            reason: body.reason,
            createdAt: now,
          });

          return Response.json({ success: true, updatedCount: count });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
