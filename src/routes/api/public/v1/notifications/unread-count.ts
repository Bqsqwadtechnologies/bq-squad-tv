import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { maybeDeliverDueReminders } from "@/lib/server/title-reminders";
import { requireVerifiedViewer } from "@/lib/server/access";

export const Route = createFileRoute("/api/public/v1/notifications/unread-count")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { user } = await requireVerifiedViewer(request);
          const fs = await Firestore.create();
          await maybeDeliverDueReminders(fs);
          // Notifications are written to users/{uid}/notifications (approvals, owner
          // broadcasts, publish alerts), so count from the same collection.
          const notifs = await fs.query("users/" + user.uid + "/notifications", {
            limit: 50,
          });
          const unread = notifs.filter((n: Record<string, unknown>) => n["read"] !== true).length;
          return Response.json({ unreadCount: unread });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
