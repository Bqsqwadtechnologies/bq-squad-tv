import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { canControlParty, displayName, partySponsors, publicParty } from "@/lib/server/watch-party";

const partyActionSchema = z.object({
  action: z.enum([
    "join",
    "sync",
    "heartbeat",
    "chat",
    "kick",
    "end",
    "set_control",
    "sponsor",
    "unsponsor",
  ]),
  /** sponsor: the people the caller will pay for (their streams of this title, at the normal rate). */
  targetUids: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
  /** set_control: whether targetUid (or everyone, when targetUid is "*") may control playback. */
  canControl: z.boolean().optional(),
  currentTime: z.number().min(0).optional(),
  playbackState: z.enum(["playing", "paused", "buffering"]).optional(),
  message: z.string().trim().max(500).optional(),
  targetUid: z.string().trim().optional(),
});

export const Route = createFileRoute("/api/public/v1/watch-parties/$partyId")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        try {
          const { partyId } = params;
          const fs = await Firestore.create();
          const party = await fs.getDoc(`watch_parties/${partyId}`);
          if (!party) {
            throw new ApiError(404, "ROOM_NOT_FOUND", "Watch party not found.");
          }

          // Fetch recent chat messages
          const chatDocs = await fs.query(`watch_parties/${partyId}/chat`).catch(() => []);
          const messages = chatDocs
            .sort(
              (a, b) =>
                new Date(String(a["createdAt"] || "")).getTime() -
                new Date(String(b["createdAt"] || "")).getTime(),
            )
            .slice(-50);

          return Response.json({
            ...publicParty(party),
            chatMessages: messages,
          });
        } catch (error) {
          return errorBody(error);
        }
      },

      POST: async ({ params, request }) => {
        try {
          const { partyId } = params;
          const user = await requireUser(request);
          const body = await parseBody(request, partyActionSchema);
          const fs = await Firestore.create();

          const party = await fs.getDoc(`watch_parties/${partyId}`);
          if (!party) {
            throw new ApiError(404, "ROOM_NOT_FOUND", "Watch party not found.");
          }
          if (party["status"] === "ended" && body.action !== "chat") {
            throw new ApiError(400, "PARTY_ENDED", "This watch party has already ended.");
          }

          const now = new Date().toISOString();
          const isHost = party["hostUid"] === user.uid;
          const participants = Array.isArray(party["participants"])
            ? [...party["participants"]]
            : [];

          // 1. JOIN
          if (body.action === "join") {
            // Check if kicked
            if (Array.isArray(party["kickedUids"]) && party["kickedUids"].includes(user.uid)) {
              throw new ApiError(
                403,
                "KICKED_FROM_PARTY",
                "You have been removed from this watch party by the host.",
              );
            }

            // Check kids mode / age restriction
            const userProfile = await fs.getDoc(`users/${user.uid}`).catch(() => null);
            const isKids = Boolean(
              userProfile?.["isUnder18"] ||
              userProfile?.["kidsModeLocked"] ||
              userProfile?.["kidsModeActive"],
            );
            const restrictedRatings = ["18+", "R", "TV-MA", "NC-17", "ADULT"];
            const contentRating = String(party["contentRating"] || "").toUpperCase();

            if (isKids && restrictedRatings.some((r) => contentRating.includes(r))) {
              throw new ApiError(
                403,
                "AGE_RESTRICTED",
                "Watch party contains age-restricted content blocked by Kids Safe Mode.",
              );
            }

            const maxParticipants = Number(party["maxParticipants"] || 20);
            const existingIndex = participants.findIndex((p) => p.uid === user.uid);

            if (existingIndex < 0) {
              if (participants.length >= maxParticipants) {
                throw new ApiError(
                  400,
                  "ROOM_FULL",
                  `This watch party has reached its limit of ${maxParticipants} participants.`,
                );
              }
              participants.push({
                uid: user.uid,
                email: user.email || "Viewer",
                name: displayName(user.email),
                joinedAt: now,
                billedMinutes: 0,
                lastHeartbeat: now,
                isHost,
              });
            } else {
              participants[existingIndex].lastHeartbeat = now;
            }

            await fs.patchDoc(`watch_parties/${partyId}`, {
              participants,
              updatedAt: now,
            });

            await fs.setDoc(`users/${user.uid}/watch_parties/${partyId}`, {
              partyId,
              roomCode: party["roomCode"],
              title: party["title"],
              role: isHost ? "host" : "viewer",
              updatedAt: now,
            });

            return Response.json({
              success: true,
              message: "Joined watch party successfully.",
              party: publicParty({ ...party, participants }),
            });
          }

          // 2. SYNC (play/pause/seek by the host or someone the host allowed)
          if (body.action === "sync") {
            if (!canControlParty(party, user.uid)) {
              throw new ApiError(
                403,
                "CONTROL_NOT_ALLOWED",
                "The host has not given you control of playback.",
              );
            }
            if (!participants.some((p) => p.uid === user.uid)) {
              throw new ApiError(403, "NOT_IN_PARTY", "Join the watch party first.");
            }

            const patch: Record<string, unknown> = { updatedAt: now };
            if (body.currentTime !== undefined) patch["currentTime"] = body.currentTime;
            if (body.playbackState) patch["playbackState"] = body.playbackState;
            patch["controlledBy"] = displayName(user.email);
            // Everyone's player jumps to the same moment; the time lets late pollers catch up.
            patch["syncedAt"] = now;

            await fs.patchDoc(`watch_parties/${partyId}`, patch);

            return Response.json({
              success: true,
              currentTime: body.currentTime,
              playbackState: body.playbackState,
              syncedAt: now,
            });
          }

          // 3. HEARTBEAT (presence only; each viewer's own playback session does the billing)
          if (body.action === "heartbeat") {
            const index = participants.findIndex((p) => p.uid === user.uid);
            if (index >= 0) {
              participants[index].lastHeartbeat = now;
              await fs.patchDoc(`watch_parties/${partyId}`, { participants, updatedAt: now });
            }
            return Response.json({ success: true, inParty: index >= 0 });
          }

          // 4. CHAT
          if (body.action === "chat") {
            if (!body.message) {
              throw new ApiError(400, "MISSING_MESSAGE", "Message body is required.");
            }
            const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            const chatMsg = {
              id: msgId,
              senderUid: user.uid,
              senderName: displayName(user.email),
              isHost,
              message: body.message,
              createdAt: now,
            };

            await fs.setDoc(`watch_parties/${partyId}/chat/${msgId}`, chatMsg);

            return Response.json({ success: true, message: chatMsg });
          }

          // 5. KICK (Host only)
          if (body.action === "kick") {
            if (!isHost) {
              throw new ApiError(403, "HOST_ONLY", "Only the party host can kick participants.");
            }
            if (!body.targetUid) {
              throw new ApiError(400, "MISSING_TARGET", "targetUid is required to kick.");
            }
            if (body.targetUid === user.uid) {
              throw new ApiError(400, "INVALID_TARGET", "Host cannot kick themselves.");
            }

            const updatedParticipants = participants.filter((p) => p.uid !== body.targetUid);
            const kickedUids = Array.isArray(party["kickedUids"]) ? [...party["kickedUids"]] : [];
            if (!kickedUids.includes(body.targetUid)) {
              kickedUids.push(body.targetUid);
            }

            // A removed viewer is no longer paid for by anyone in the room.
            const sponsors = partySponsors(party);
            delete sponsors[body.targetUid];
            await fs.patchDoc(`watch_parties/${partyId}`, {
              participants: updatedParticipants,
              kickedUids,
              sponsors,
              updatedAt: now,
            });

            return Response.json({ success: true, message: "Participant kicked." });
          }

          // 6. CONTROL (Host only): choose who may play, pause or skip for everyone.
          if (body.action === "set_control") {
            if (!isHost) {
              throw new ApiError(403, "HOST_ONLY", "Only the host chooses who controls playback.");
            }
            if (!body.targetUid || body.canControl === undefined) {
              throw new ApiError(400, "MISSING_TARGET", "Choose a participant and a setting.");
            }
            if (body.targetUid === "*") {
              await fs.patchDoc(`watch_parties/${partyId}`, {
                everyoneControls: body.canControl,
                updatedAt: now,
              });
              return Response.json({ success: true, everyoneControls: body.canControl });
            }
            const current = Array.isArray(party["controllerUids"])
              ? party["controllerUids"].filter((uid): uid is string => typeof uid === "string")
              : [];
            const next = body.canControl
              ? Array.from(new Set([...current, body.targetUid]))
              : current.filter((uid) => uid !== body.targetUid);
            await fs.patchDoc(`watch_parties/${partyId}`, { controllerUids: next, updatedAt: now });
            return Response.json({ success: true, controllerUids: next });
          }

          // 7. SPONSOR: anyone in the room can pay for chosen people. It keeps going after the
          // payer leaves, until the payer stops it, the person declines, or the party ends.
          if (body.action === "sponsor") {
            if (!participants.some((p) => p.uid === user.uid)) {
              throw new ApiError(403, "NOT_IN_PARTY", "Join the watch party first.");
            }
            const targets = Array.from(
              new Set([...(body.targetUids ?? []), ...(body.targetUid ? [body.targetUid] : [])]),
            ).filter((uid) => uid !== user.uid);
            if (targets.length === 0) {
              throw new ApiError(400, "MISSING_TARGET", "Choose who you want to pay for.");
            }
            const inRoom = new Set(participants.map((p) => String(p.uid)));
            if (targets.some((uid) => !inRoom.has(uid))) {
              throw new ApiError(400, "NOT_IN_PARTY", "You can only pay for people in this room.");
            }
            const sponsors = partySponsors(party);
            for (const uid of targets) {
              sponsors[uid] = {
                payerUid: user.uid,
                payerName: displayName(user.email),
                since: now,
              };
            }
            await fs.patchDoc(`watch_parties/${partyId}`, { sponsors, updatedAt: now });
            return Response.json({ success: true, sponsors });
          }

          // 8. UNSPONSOR: the payer stops paying, or the person declines being paid for.
          if (body.action === "unsponsor") {
            const sponsors = partySponsors(party);
            const targets = Array.from(
              new Set([...(body.targetUids ?? []), ...(body.targetUid ? [body.targetUid] : [])]),
            );
            if (targets.length === 0) targets.push(user.uid);
            for (const uid of targets) {
              const entry = sponsors[uid];
              if (!entry) continue;
              if (entry.payerUid !== user.uid && uid !== user.uid) {
                throw new ApiError(
                  403,
                  "NOT_YOUR_SPONSORSHIP",
                  "Only the payer or the person paid for can stop this.",
                );
              }
              delete sponsors[uid];
            }
            await fs.patchDoc(`watch_parties/${partyId}`, { sponsors, updatedAt: now });
            return Response.json({ success: true, sponsors });
          }

          // 9. END (Host only)
          if (body.action === "end") {
            if (!isHost) {
              throw new ApiError(403, "HOST_ONLY", "Only the party host can end the room.");
            }

            await fs.patchDoc(`watch_parties/${partyId}`, {
              status: "ended",
              endedAt: now,
              updatedAt: now,
            });

            return Response.json({ success: true, message: "Watch party ended." });
          }

          throw new ApiError(400, "INVALID_ACTION", "Unknown watch party action.");
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
