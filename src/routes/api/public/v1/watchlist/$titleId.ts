import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { requireVerifiedViewer } from "@/lib/server/access";

export const Route = createFileRoute("/api/public/v1/watchlist/$titleId")({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const { user } = await requireVerifiedViewer(request);
          const titleId = params.titleId;
          const fs = await Firestore.create();
          // Saved items live at watchlist/{uid}_{titleId} (see the POST handler). Remove that,
          // and the older per-user location too in case an item was saved there.
          await fs.deleteDoc(`watchlist/${user.uid}_${titleId}`);
          await fs.deleteDoc(`users/${user.uid}/watchlist/${titleId}`).catch(() => undefined);
          return Response.json({ removed: true, titleId });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
