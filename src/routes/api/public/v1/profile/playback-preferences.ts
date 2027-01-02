import { requireVerifiedViewer } from "@/lib/server/access";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody } from "@/lib/server/api";
import { isCaptionLanguage } from "@/lib/caption-languages";
import { normalizePlaybackPreferences } from "@/lib/playback-preferences";

const language = z
  .string()
  .refine((value) => value === "original" || isCaptionLanguage(value), "Unsupported language.");

const schema = z
  .object({
    subtitlesEnabled: z.boolean().optional(),
    subtitleLanguage: language.optional(),
    audioLanguage: language.optional(),
    captionSize: z.enum(["small", "medium", "large"]).optional(),
  })
  .strict();

const noStore = { "cache-control": "private, no-store" };

/** Subtitle and audio choices shared by the website and the Android app. */
export const Route = createFileRoute("/api/public/v1/profile/playback-preferences")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { user } = await requireVerifiedViewer(request);
          const fs = await Firestore.create();
          const profile = await fs.getDoc("users/" + user.uid);
          return Response.json(normalizePlaybackPreferences(profile?.["playbackPreferences"]), {
            headers: noStore,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      PUT: async ({ request }) => {
        try {
          const { user } = await requireVerifiedViewer(request);
          const body = await parseBody(request, schema);
          const fs = await Firestore.create();
          const profile = await fs.getDoc("users/" + user.uid);
          const merged = normalizePlaybackPreferences({
            ...normalizePlaybackPreferences(profile?.["playbackPreferences"]),
            ...body,
          });
          await fs.patchDoc("users/" + user.uid, {
            playbackPreferences: merged,
            playbackPreferencesUpdatedAt: new Date().toISOString(),
          });
          return Response.json(merged, { headers: noStore });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
