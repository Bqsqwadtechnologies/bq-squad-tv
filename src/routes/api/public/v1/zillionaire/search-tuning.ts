import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { invalidateCatalogCache } from "@/lib/server/catalog-cache";
import {
  getDiscoverySettings,
  listSearchRules,
  popularSearchTerms,
  searchRuleFromDoc,
} from "@/lib/server/discovery";
import { normalizeSearch } from "@/lib/discovery/search";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const assetIds = z.array(z.string().regex(ID)).max(50).default([]);

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    id: z.string().regex(ID).optional(),
    queryTerm: z.string().trim().min(1).max(60),
    synonyms: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
    pinnedAssetId: z.string().regex(ID).nullable().default(null),
    boostAssetIds: assetIds,
    boostMultiplier: z.number().min(1).max(5).default(1),
    hiddenAssetIds: assetIds,
    active: z.boolean().default(true),
  }),
  z.object({ action: z.literal("delete"), id: z.string().regex(ID) }),
  z.object({
    action: z.literal("settings"),
    topRatedMinRatings: z.number().int().min(1).max(1000),
  }),
]);

/**
 * Zillionaire → Search Tuning and the home "Top Rated" rule.
 * GET  — saved rules with this week's search counts, popular searches, and the ranking setting.
 * POST — save or delete a rule, or change how many ratings a title needs to be ranked.
 */
export const Route = createFileRoute("/api/public/v1/zillionaire/search-tuning")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "catalog");
          const [rules, popular, settings] = await Promise.all([
            listSearchRules(fs),
            popularSearchTerms(fs, 500),
            getDiscoverySettings(fs),
          ]);
          const weekly = new Map(popular.map((row) => [row.term, row.thisWeek]));
          const ids = [
            ...new Set(
              rules.flatMap((r) => [r.pinnedAssetId, ...r.boostAssetIds, ...r.hiddenAssetIds]),
            ),
          ].filter((id): id is string => !!id);
          const titles = new Map<string, string>();
          await Promise.all(
            ids.slice(0, 200).map(async (id) => {
              const asset = await fs.getDoc("contentAssets/" + id).catch(() => null);
              titles.set(id, asset && typeof asset["title"] === "string" ? asset["title"] : "");
            }),
          );
          return Response.json(
            {
              rules: rules.map((rule) => ({
                ...rule,
                searchesThisWeek: weekly.get(normalizeSearch(rule.queryTerm)) ?? 0,
              })),
              assetTitles: Object.fromEntries(titles),
              popularSearches: popular.slice(0, 20),
              settings,
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "catalog");
          const body = await parseBody(request, actionSchema);
          const now = new Date().toISOString();

          if (body.action === "settings") {
            const before = await getDiscoverySettings(fs);
            await fs.setDoc("platformSettings/discovery", {
              topRatedMinRatings: body.topRatedMinRatings,
              updatedAt: now,
              updatedBy: user.uid,
            });
            await writeAuditLog(fs, {
              actorUid: user.uid,
              actorEmail: user.email ?? null,
              action: "discovery.settings_updated",
              targetType: "platformSettings",
              targetId: "discovery",
              reason: "Changed how many ratings a title needs for Top Rated",
              before,
              after: { topRatedMinRatings: body.topRatedMinRatings },
            });
            invalidateCatalogCache();
            return Response.json({
              success: true,
              settings: { topRatedMinRatings: body.topRatedMinRatings },
            });
          }

          if (body.action === "delete") {
            const existing = await fs.getDoc("searchTuningRules/" + body.id);
            if (!existing) throw new ApiError(404, "RULE_NOT_FOUND", "This rule no longer exists.");
            await fs.deleteDoc("searchTuningRules/" + body.id);
            await writeAuditLog(fs, {
              actorUid: user.uid,
              actorEmail: user.email ?? null,
              action: "search_tuning.rule_deleted",
              targetType: "searchTuningRule",
              targetId: body.id,
              reason: "Deleted search tuning rule",
              before: existing,
            });
            invalidateCatalogCache();
            return Response.json({ success: true });
          }

          const id = body.id ?? crypto.randomUUID().replace(/-/g, "");
          const existing = body.id ? await fs.getDoc("searchTuningRules/" + id) : null;
          if (body.id && !existing)
            throw new ApiError(404, "RULE_NOT_FOUND", "This rule no longer exists.");
          const duplicate = (await listSearchRules(fs)).find(
            (rule) =>
              rule.id !== id && normalizeSearch(rule.queryTerm) === normalizeSearch(body.queryTerm),
          );
          if (duplicate)
            throw new ApiError(
              409,
              "RULE_EXISTS",
              "There is already a rule for this search term. Edit that one instead.",
            );
          const doc = {
            queryTerm: body.queryTerm,
            synonyms: [...new Set(body.synonyms)],
            pinnedAssetId: body.pinnedAssetId,
            boostAssetIds: [...new Set(body.boostAssetIds)],
            boostMultiplier: body.boostMultiplier,
            hiddenAssetIds: [...new Set(body.hiddenAssetIds)],
            active: body.active,
            createdAt: existing?.["createdAt"] ?? now,
            updatedAt: now,
            updatedBy: user.uid,
          };
          await fs.setDoc("searchTuningRules/" + id, doc);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            actorEmail: user.email ?? null,
            action: existing ? "search_tuning.rule_updated" : "search_tuning.rule_created",
            targetType: "searchTuningRule",
            targetId: id,
            reason: `Search tuning for "${body.queryTerm}"`,
            before: existing,
            after: doc,
          });
          invalidateCatalogCache();
          return Response.json({ success: true, rule: searchRuleFromDoc({ __id: id, ...doc }) });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
