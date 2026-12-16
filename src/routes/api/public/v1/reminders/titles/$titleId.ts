import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import {
  cancelTitleReminder,
  maybeDeliverDueReminders,
  titleReminderPath,
} from "@/lib/server/title-reminders";

function checkId(titleId: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(titleId)) {
    throw new ApiError(400, "TITLE_ID_INVALID", "The title identifier is invalid.");
  }
  return titleId;
}

export const Route = createFileRoute("/api/public/v1/reminders/titles/$titleId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          const titleId = checkId(params.titleId);
          const fs = await Firestore.create();
          await maybeDeliverDueReminders(fs);
          const reminder = await fs.getDoc(titleReminderPath(user.uid, titleId));
          return Response.json({
            reminder:
              reminder && reminder["status"] !== "cancelled" ? { id: titleId, ...reminder } : null,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          const titleId = checkId(params.titleId);
          const fs = await Firestore.create();
          await cancelTitleReminder(fs, user.uid, titleId);
          return Response.json({ cancelled: true, titleId });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
