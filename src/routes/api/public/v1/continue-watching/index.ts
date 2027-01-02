import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { requireVerifiedViewer } from "@/lib/server/access";
import {
  MAX_CONTINUE_WATCHING_ITEMS,
  toContinueWatchingItem,
  type ContinueWatchingItem,
} from "@/lib/continue-watching";

// Continue Watching for the signed-in viewer. Reads the same resume positions that the website
// and Android players save, so a title started on one device continues on the other.
export const Route = createFileRoute("/api/public/v1/continue-watching/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { user } = await requireVerifiedViewer(request);
          const fs = await Firestore.create();
          const rows = await fs.query(`users/${user.uid}/resumePositions`);
          const items = rows
            .map(toContinueWatchingItem)
            .filter(
              (item): item is ContinueWatchingItem => item !== null && item.positionSeconds > 5,
            )
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, MAX_CONTINUE_WATCHING_ITEMS);
          return Response.json({ items }, { headers: { "cache-control": "private, no-store" } });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
