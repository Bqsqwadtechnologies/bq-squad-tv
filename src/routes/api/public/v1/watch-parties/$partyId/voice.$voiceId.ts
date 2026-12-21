import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";

/** Plays a watch party voice note. Only people in that room can hear it. */
export const Route = createFileRoute("/api/public/v1/watch-parties/$partyId/voice/$voiceId")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        try {
          const { partyId, voiceId } = params;
          if (
            !/^[A-Za-z0-9_-]{1,100}$/.test(partyId) ||
            !/^msg_[A-Za-z0-9_]{1,60}$/.test(voiceId)
          ) {
            throw new ApiError(404, "VOICE_NOTE_NOT_FOUND", "This voice note was not found.");
          }
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const party = await fs.getDoc(`watch_parties/${partyId}`);
          if (!party) throw new ApiError(404, "ROOM_NOT_FOUND", "Watch party not found.");
          const participants = Array.isArray(party["participants"])
            ? (party["participants"] as Array<{ uid?: unknown }>)
            : [];
          const allowed =
            party["hostUid"] === user.uid || participants.some((p) => p.uid === user.uid);
          if (!allowed) {
            throw new ApiError(403, "NOT_IN_PARTY", "Join the watch party to hear voice notes.");
          }
          const note = await fs.getDoc(`watch_parties/${partyId}/voice/${voiceId}`);
          if (!note || typeof note["audio"] !== "string") {
            throw new ApiError(404, "VOICE_NOTE_NOT_FOUND", "This voice note was not found.");
          }
          const bytes = Buffer.from(note["audio"], "base64");
          return new Response(bytes, {
            status: 200,
            headers: {
              "content-type": String(note["mimeType"] ?? "audio/mp4"),
              "content-length": String(bytes.length),
              "cache-control": "private, max-age=86400, immutable",
              "x-content-type-options": "nosniff",
            },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
