import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { invalidateCatalogCache } from "@/lib/server/catalog-cache";
import {
  AUTH_BACKDROP_MAX_PICKS,
  AUTH_BACKDROP_SETTINGS_DOC,
  backdropPosterUrl,
  normalizeAuthBackdropSettings,
} from "@/lib/server/auth-backdrop";

const schema = z.object({
  enabled: z.boolean(),
  includeTopRated: z.boolean(),
  includeTrending: z.boolean(),
  titleIds: z.array(z.string().trim().min(1).max(200)).max(AUTH_BACKDROP_MAX_PICKS),
});

type Doc = Record<string, unknown> & { __id?: string };

/** Zillionaire settings for the poster wall behind sign-in and sign-up. */
export const Route = createFileRoute("/api/public/v1/zillionaire/auth-backdrop")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "catalog");
          const [raw, assets] = await Promise.all([
            fs.getDoc(AUTH_BACKDROP_SETTINGS_DOC).catch(() => null),
            fs
              .query("contentAssets", {
                filters: [{ field: "contentStatus", op: "EQUAL", value: "published" }],
                limit: 500,
              })
              .catch(() => [] as Doc[]),
          ]);
          // Titles the Zillionaire can pick from: published, with a poster.
          const titles = (assets as Doc[])
            .map((asset) => ({
              id: String(asset.__id ?? ""),
              title: typeof asset["title"] === "string" ? asset["title"] : "Untitled",
              posterUrl: backdropPosterUrl(asset),
              averageStars: Number(asset["averageStars"] || 0),
              ratingCount: Number(asset["ratingCount"] || 0),
              adultOnly: asset["adultOnly"] === true,
            }))
            .filter((row) => row.id && row.posterUrl)
            .sort((a, b) => a.title.localeCompare(b.title));
          return Response.json({ settings: normalizeAuthBackdropSettings(raw), titles });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "catalog");
          const body = await parseBody(request, schema);
          const settings = normalizeAuthBackdropSettings(body);
          const now = new Date().toISOString();
          await fs.setDoc(AUTH_BACKDROP_SETTINGS_DOC, {
            ...settings,
            updatedAt: now,
            updatedBy: user.uid,
          });
          await fs.setDoc("auditLog/" + crypto.randomUUID(), {
            actorUid: user.uid,
            action: "auth_backdrop.updated",
            details: settings,
            createdAt: now,
          });
          invalidateCatalogCache("auth-backdrop:");
          return Response.json({ success: true, settings });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
