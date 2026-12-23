import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { blockUser, listBlocks, unblockUser } from "@/lib/server/user-blocks";

const blockSchema = z.object({
  kind: z.enum(["content_comment", "producer_comment", "live_chat", "party_chat", "producer"]),
  id: z.string().trim().min(1).max(120),
  contextId: z.string().trim().min(1).max(120).optional(),
});
const unblockSchema = z.object({ blockId: z.string().trim().min(1).max(64) });

/** One block list per account, shared by the website and the Android app. */
export const Route = createFileRoute("/api/public/v1/user/blocks")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          return Response.json({ blocks: await listBlocks(fs, user.uid) });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, blockSchema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "user-block:" + user.uid, {
            limit: 30,
            windowMs: 60 * 60_000,
          });
          const result = await blockUser(fs, user.uid, body);
          return Response.json({
            ...result,
            message: `${result.label} is blocked. You won't see their comments or chat messages.`,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      DELETE: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, unblockSchema);
          const fs = await Firestore.create();
          await unblockUser(fs, user.uid, body.blockId);
          return Response.json({ success: true });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
