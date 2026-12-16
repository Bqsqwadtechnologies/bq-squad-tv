import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import {
  listTitleReminders,
  maybeDeliverDueReminders,
  scheduleTitleReminder,
} from "@/lib/server/title-reminders";

const scheduleSchema = z
  .object({
    titleId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
    remindAt: z.string().trim().min(1).max(40),
    titleName: z.string().trim().max(200).optional(),
    posterUrl: z.string().url().max(2000).optional(),
  })
  .strict();

export const Route = createFileRoute("/api/public/v1/reminders/titles/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await maybeDeliverDueReminders(fs);
          const reminders = await listTitleReminders(fs, user.uid);
          return Response.json({ reminders });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, scheduleSchema);
          const fs = await Firestore.create();
          const asset = await fs.getDoc("contentAssets/" + body.titleId);
          if (!asset) {
            throw new ApiError(404, "TITLE_NOT_FOUND", "This title could not be found.");
          }
          const titleName =
            (typeof asset["title"] === "string" && asset["title"].trim()) ||
            body.titleName ||
            "Untitled";
          const posterUrl =
            (typeof asset["posterUrl"] === "string" && asset["posterUrl"]) ||
            body.posterUrl ||
            null;
          const reminder = await scheduleTitleReminder(fs, user.uid, {
            titleId: body.titleId,
            titleName,
            posterUrl,
            remindAt: body.remindAt,
          });
          return Response.json({ scheduled: true, reminder });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
