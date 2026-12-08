import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { resolvePlatformAccess } from "@/lib/server/roles";
import { fileBoxViewer, listFileBox } from "@/lib/server/storage/file-box";
import { rescueApprovedTitles } from "@/lib/server/published-titles";

export const Route = createFileRoute("/api/public/v1/file-box/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const access = await resolvePlatformAccess(
            fs,
            user.uid,
            user.email,
            user.customClaims,
            user.emailVerified === true,
          );
          const viewer = fileBoxViewer(user.uid, access);
          if (viewer.isOwner) {
            await rescueApprovedTitles(fs).catch(() => undefined);
          }
          const items = await listFileBox(fs, viewer);
          const totalBytes = items.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0);
          return Response.json(
            {
              items,
              totalCount: items.length,
              totalBytes,
              scope: viewer.isOwner ? "platform" : "mine",
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
