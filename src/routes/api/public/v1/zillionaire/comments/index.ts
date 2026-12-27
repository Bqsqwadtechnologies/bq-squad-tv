import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";

const actionSchema = z
  .object({
    commentId: z.string().min(1),
    action: z.enum(["approve", "hide", "delete"]),
  })
  .strict();

export const Route = createFileRoute("/api/public/v1/zillionaire/comments/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "moderation");

          const snap = await fs.getCollection("commentsQueue");
          const items = Array.isArray(snap) ? snap.map((doc: any) => doc.data || doc) : [];

          return Response.json({
            comments: items,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "moderation");

          const body = await parseBody(request, actionSchema);
          await fs.setDoc(`commentsQueue/${body.commentId}`, {
            status: body.action === "approve" ? "approved" : "hidden",
            moderatedAt: new Date().toISOString(),
            moderatedBy: user.email,
          });

          return Response.json({ success: true, action: body.action });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
