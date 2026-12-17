import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { createHandoff } from "@/lib/server/web-handoff";

const schema = z.object({ next: z.string().max(512).optional() });

/**
 * Called by the signed-in Android app. Returns a website link that signs the same account in
 * once, then opens the requested console (for example the Producer Console).
 */
export const Route = createFileRoute("/api/public/v1/auth/web/handoff")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, schema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, `web-handoff:${user.uid}`, { limit: 20, windowMs: 600_000 });
          const handoff = await createHandoff(fs, user.uid, body.next ?? "/producer");
          const site = new URL(request.url).origin;
          return Response.json(
            {
              url: `${site}/auth/handoff#code=${handoff.code}`,
              next: handoff.next,
              expiresAt: handoff.expiresAt,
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
