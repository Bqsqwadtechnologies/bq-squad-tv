import { requireVerifiedViewer } from "@/lib/server/access";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getUserProfile, parseBody } from "@/lib/server/api";

const schema = z
  .object({
    themeMode: z.enum(["system", "light", "dark"]),
  })
  .strict();

// Light is the default on the website and the app; System and Dark are opt-in.
const DEFAULT_THEME = "light" as const;

export const Route = createFileRoute("/api/public/v1/profile/preferences")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { user } = await requireVerifiedViewer(request);
          const fs = await Firestore.create();
          const [profile, access] = await Promise.all([
            fs.getDoc("users/" + user.uid),
            getUserProfile(fs, user.uid),
          ]);
          const stored = profile?.["themeMode"];
          const themeMode =
            stored === "light" || stored === "dark" || stored === "system" ? stored : DEFAULT_THEME;
          return Response.json(
            {
              themeMode,
              // Settings uses these to keep Kids mode locked on for under-18 accounts.
              isUnder18: access.isUnder18,
              kidsModeLocked: access.isUnder18 || profile?.["kidsModeLocked"] === true,
              kidsSafeMode: access.kidsSafeMode,
            },
            { headers: { "cache-control": "private, no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
      PUT: async ({ request }) => {
        try {
          const { user } = await requireVerifiedViewer(request);
          const body = await parseBody(request, schema);
          const fs = await Firestore.create();
          await fs.patchDoc("users/" + user.uid, {
            themeMode: body.themeMode,
            themeUpdatedAt: new Date().toISOString(),
          });
          return Response.json(
            { saved: true, themeMode: body.themeMode },
            {
              headers: { "cache-control": "private, no-store" },
            },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
