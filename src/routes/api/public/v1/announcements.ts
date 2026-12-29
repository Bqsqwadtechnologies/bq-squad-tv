import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { isLive, listAnnouncements } from "@/lib/server/announcements";

/** Banners that are live right now, for the website's announcement bar. */
export const Route = createFileRoute("/api/public/v1/announcements")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const fs = await Firestore.create();
          const items = (await listAnnouncements(fs)).filter((a) => isLive(a)).slice(0, 10);
          return Response.json(
            {
              announcements: items.map((a) => ({
                id: a.id,
                title: a.title,
                message: a.message,
                targetAudience: a.targetAudience,
                bannerType: a.bannerType,
                ctaText: a.ctaText,
                ctaLink: a.ctaLink,
                updatedAt: a.updatedAt,
              })),
            },
            { headers: { "cache-control": "public, max-age=60" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
