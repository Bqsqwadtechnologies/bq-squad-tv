import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { AD_PLACEMENTS_DOC, readPlacementConfig } from "@/lib/server/self-serve-ads";

const setting = z.object({
  enabled: z.boolean(),
  anchor: z.enum(["top", "middle", "bottom"]),
  size: z.enum(["compact", "standard", "large"]),
  rotateSeconds: z.number().int().min(3).max(60),
  showSponsoredLabel: z.boolean(),
  maxAdsInRotation: z.number().int().min(1).max(20),
  frequencyMinutes: z.number().int().min(1).max(1_440).default(10),
  closeAfterSeconds: z.number().int().min(0).max(30).default(5),
});
const schema = z.object({
  home_banner: setting.optional(),
  web_banner: setting.optional(),
  app_banner: setting.optional(),
  interstitial: setting.optional(),
});

/** Where banners and the pop-up sit and how they rotate, edited from the preview page. */
export const Route = createFileRoute("/api/public/v1/zillionaire/ads/placements")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "ads");
          return Response.json({
            placements: readPlacementConfig(await fs.getDoc(AD_PLACEMENTS_DOC)),
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      PUT: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "ads");
          const body = await parseBody(request, schema);
          const before = await fs.getDoc(AD_PLACEMENTS_DOC);
          // Unsent places keep their current settings.
          const next = {
            ...readPlacementConfig(before),
            ...Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)),
            updatedAt: new Date().toISOString(),
            updatedBy: user.uid,
          };
          await fs.setDoc(AD_PLACEMENTS_DOC, next);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            actorEmail: user.email,
            action: "ads.placements.update",
            targetType: "config",
            targetId: "adPlacements",
            reason: "Updated ad placements (website and app)",
            before,
            after: next,
          });
          return Response.json({ placements: readPlacementConfig(next) });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
