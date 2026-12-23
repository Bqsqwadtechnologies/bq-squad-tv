import { createFileRoute } from "@tanstack/react-router";
import {
  broadcastPartyEvent,
  shouldBroadcastPartyAction,
} from "@/lib/server/watch-party-broadcast";
import { z } from "zod";
import { ApiError, encodeFields, Firestore } from "@/lib/server/firebase-admin";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { optionalViewer } from "@/lib/server/catalog-cache";
import { getBlockedUids, withoutBlocked } from "@/lib/server/user-blocks";
import { canControlParty, displayName, partySponsors, publicParty } from "@/lib/server/watch-party";
import {
  VOICE_NOTE_MAX_BASE64,
  VOICE_NOTE_MIME_TYPES,
  checkVoiceNote,
} from "@/lib/server/watch-party-voice";

const partyActionSchema = z.object({
  action: z.enum([
    "join",
    "sync",
    "heartbeat",
    "chat",
    "voice_note",
    "kick",
    "end",
    "set_control",
    "sponsor",
    "unsponsor",
    "call_state",
    "call_mute",
    "signal",
    "signals",
    "ice_servers",
    "queue_add",
    "queue_remove",
    "queue_play",
  ]),
  /** Up next: a title to add (queue_add) or a queued item to remove or play now. */
  contentAssetId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .optional(),
  itemId: z.string().trim().max(80).optional(),
  /** Video/voice call: this viewer's own state, a host mute, or a connection message. */
  inCall: z.boolean().optional(),
  micOn: z.boolean().optional(),
  camOn: z.boolean().optional(),
  muted: z.boolean().optional(),
  kind: z.enum(["offer", "answer", "bye"]).optional(),
  sdp: z.string().max(30_000).optional(),
  /** sponsor: the people the caller will pay for (their streams of this title, at the normal rate). */
  targetUids: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
  /** set_control: whether targetUid (or everyone, when targetUid is "*") may control playback. */
  canControl: z.boolean().optional(),
  currentTime: z.number().min(0).optional(),
  playbackState: z.enum(["playing", "paused", "buffering"]).optional(),
  message: z.string().trim().max(500).optional(),
  /** voice_note: a short recording (base64), up to 60 seconds and about 300 KB. */
  audio: z
    .string()
    .max(VOICE_NOTE_MAX_BASE64)
    .regex(/^[A-Za-z0-9+/=]+$/)
    .optional(),
  audioMimeType: z.enum(VOICE_NOTE_MIME_TYPES).optional(),
  durationMs: z.number().int().min(500).max(60_000).optional(),
  targetUid: z.string().trim().optional(),
});

type PartyParticipant = Record<string, unknown> & { uid?: unknown };

/** Changes the participant list inside a transaction so two people's updates never overwrite. */
async function updateParticipants<T>(
  fs: Firestore,
  partyId: string,
  mutate: (participants: PartyParticipant[]) => T,
): Promise<T> {
  const path = `watch_parties/${partyId}`;
  return fs.transact([path], (docs) => {
    const party = docs[0];
    if (!party) throw new ApiError(404, "ROOM_NOT_FOUND", "Watch party not found.");
    const participants = Array.isArray(party["participants"])
      ? (party["participants"] as PartyParticipant[]).map((p) => ({ ...p }))
      : [];
    const result = mutate(participants);
    return {
      result,
      writes: [
        {
          update: {
            name: fs.docName(path),
            fields: encodeFields({ participants, updatedAt: new Date().toISOString() }),
          },
          updateMask: { fieldPaths: ["participants", "updatedAt"] },
        },
      ],
    };
  });
}

const MAX_QUEUE = 30;
const RESTRICTED_RATINGS = ["18+", "R", "TV-MA", "NC-17", "ADULT"];

interface QueueItem {
  id: string;
  contentAssetId: string;
  channelId: string;
  title: string;
  posterUrl: string | null;
  contentRating: string;
  addedByUid: string;
  addedByName: string;
  addedAt: string;
}

function partyQueue(party: Record<string, unknown>): QueueItem[] {
  return Array.isArray(party["queue"])
    ? (party["queue"] as QueueItem[]).filter(
        (q) => q && typeof q.id === "string" && typeof q.contentAssetId === "string",
      )
    : [];
}

const FREE_STUN = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];

function callRelayEnabled(): boolean {
  return (
    process.env["CALL_RELAY_ENABLED"] === "true" &&
    Boolean(process.env["CLOUDFLARE_TURN_KEY_ID"]) &&
    Boolean(process.env["CLOUDFLARE_TURN_API_TOKEN"])
  );
}

/** Connection helpers for calls; the relay is only added when it is switched on. */
async function callIceServers(): Promise<unknown[]> {
  if (!callRelayEnabled()) return FREE_STUN;
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${process.env["CLOUDFLARE_TURN_KEY_ID"]}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env["CLOUDFLARE_TURN_API_TOKEN"]}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: 6 * 60 * 60 }),
      },
    );
    if (!res.ok) return FREE_STUN;
    const data = (await res.json()) as { iceServers?: unknown };
    const relay = Array.isArray(data.iceServers)
      ? data.iceServers
      : data.iceServers
        ? [data.iceServers]
        : [];
    return [...FREE_STUN, ...relay];
  } catch {
    return FREE_STUN;
  }
}

/**
 * Saving database reads: everyone in a room asks for it every few seconds. Each server keeps the
 * room for 2 s and the chat until a new message arrives, so viewers on the same server share one
 * read, and the chat is only read again when someone has written in it.
 */
const ROOM_CACHE_MS = 2_000;
const cacheOff =
  typeof process !== "undefined" &&
  (process.env?.["VITEST"] === "true" || process.env?.["NODE_ENV"] === "test");
const roomCache = new Map<string, { at: number; doc: Record<string, unknown> | null }>();
const chatCache = new Map<string, { lastChatAt: string; messages: unknown[] }>();

async function readRoom(fs: Firestore, partyId: string) {
  const hit = roomCache.get(partyId);
  if (!cacheOff && hit && Date.now() - hit.at < ROOM_CACHE_MS) return hit.doc;
  const doc = await fs.getDoc(`watch_parties/${partyId}`);
  if (!cacheOff) {
    if (roomCache.size > 500) roomCache.clear();
    roomCache.set(partyId, { at: Date.now(), doc });
  }
  return doc;
}

async function readChat(fs: Firestore, partyId: string, lastChatAt: string) {
  const hit = chatCache.get(partyId);
  if (!cacheOff && hit && lastChatAt && hit.lastChatAt === lastChatAt) return hit.messages;
  // Only the latest 50 messages are read, not the whole chat history.
  const rows = await fs
    .query(`watch_parties/${partyId}/chat`, {
      orderByField: "createdAt",
      descending: true,
      limit: 50,
    })
    .catch(() => []);
  const messages = rows.sort(
    (a, b) =>
      new Date(String(a["createdAt"] || "")).getTime() -
      new Date(String(b["createdAt"] || "")).getTime(),
  );
  if (!cacheOff) {
    if (chatCache.size > 500) chatCache.clear();
    chatCache.set(partyId, { lastChatAt, messages });
  }
  return messages;
}

/** Device-to-device calls stay smooth up to about six people without a paid relay server. */
const MAX_CALL_PEOPLE = 6;

export const Route = createFileRoute("/api/public/v1/watch-parties/$partyId")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        try {
          const { partyId } = params;
          const fs = await Firestore.create();
          const party = await readRoom(fs, partyId);
          if (!party) {
            throw new ApiError(404, "ROOM_NOT_FOUND", "Watch party not found.");
          }

          // The app sends the chat version it already has; an unchanged chat is not read again.
          const lastChatAt = String(party["lastChatAt"] ?? "");
          const chatSince = new URL(request.url).searchParams.get("chatSince");
          if (chatSince !== null && chatSince === lastChatAt) {
            return Response.json({
              ...publicParty(party),
              lastChatAt,
              chatUnchanged: true,
              serverNow: new Date().toISOString(),
            });
          }
          const viewer = await optionalViewer(request, requireUser);
          const blocked = await getBlockedUids(fs, viewer?.uid);
          const messages = withoutBlocked(
            await readChat(fs, partyId, lastChatAt),
            blocked,
            (m) => (m as Record<string, unknown>)["senderUid"],
          );

          return Response.json({
            ...publicParty(party),
            lastChatAt,
            chatMessages: messages,
            // Lets each player work out where a playing room is now, not where it was at syncedAt.
            serverNow: new Date().toISOString(),
          });
        } catch (error) {
          return errorBody(error);
        }
      },

      POST: async ({ params, request }) => {
        const pinged = (await request
          .clone()
          .json()
          .catch(() => null)) as { action?: unknown; targetUid?: unknown } | null;
        const response = await handlePartyAction({ params, request });
        if (response.ok && shouldBroadcastPartyAction(pinged?.action)) {
          await broadcastPartyEvent(params.partyId, "changed");
          if (pinged?.action === "signal" && typeof pinged.targetUid === "string") {
            await broadcastPartyEvent(params.partyId, "signal", { to: pinged.targetUid });
          }
        }
        return response;
      },
    },
  },
});

async function handlePartyAction({
  params,
  request,
}: {
  params: { partyId: string };
  request: Request;
}): Promise<Response> {
  try {
    const { partyId } = params;
    const user = await requireUser(request);
    const body = await parseBody(request, partyActionSchema);
    const fs = await Firestore.create();

    // Picking up call messages only touches this person's own inbox, not the room.
    if (body.action === "signals") {
      const path = `watch_parties/${partyId}/inbox/${user.uid}/messages`;
      const rows = await fs.query(path, { limit: 50 }).catch(() => []);
      if (rows.length > 0) {
        await fs.commit(rows.map((row) => ({ delete: fs.docName(`${path}/${row.__id}`) })));
      }
      return Response.json({
        messages: rows
          .map((row) => ({
            from: String(row["from"] ?? ""),
            kind: String(row["kind"] ?? ""),
            sdp: String(row["sdp"] ?? ""),
            createdAt: String(row["createdAt"] ?? ""),
          }))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      });
    }

    // Anything else may change the room: this server reads it fresh and forgets its copy.
    if (body.action !== "heartbeat" && body.action !== "ice_servers") {
      roomCache.delete(partyId);
    }
    const party =
      body.action === "heartbeat" || body.action === "ice_servers"
        ? await readRoom(fs, partyId)
        : await fs.getDoc(`watch_parties/${partyId}`);
    if (!party) {
      throw new ApiError(404, "ROOM_NOT_FOUND", "Watch party not found.");
    }
    if (party["status"] === "ended" && body.action !== "chat") {
      throw new ApiError(400, "PARTY_ENDED", "This watch party has already ended.");
    }

    const now = new Date().toISOString();
    const isHost = party["hostUid"] === user.uid;
    const participants = Array.isArray(party["participants"]) ? [...party["participants"]] : [];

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
      const mine = participants.find((p) => p.uid === user.uid);
      if (!mine) return Response.json({ success: true, inParty: false });
      // Presence is good enough once a minute; fewer writes, fewer clashes.
      const last = Date.parse(String(mine.lastHeartbeat ?? ""));
      if (!Number.isFinite(last) || Date.now() - last > 45_000) {
        await updateParticipants(fs, partyId, (list) => {
          const entry = list.find((p) => p.uid === user.uid);
          if (entry) entry["lastHeartbeat"] = now;
        });
        roomCache.delete(partyId);
      }
      return Response.json({ success: true, inParty: true });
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
      // Tells everyone's app the chat changed, so unchanged chats are never re-read.
      await fs.patchDoc(`watch_parties/${partyId}`, { lastChatAt: now });

      return Response.json({ success: true, message: chatMsg });
    }

    // 4b. VOICE NOTE: kept in the room's own records (no outside storage), played by people in the room.
    if (body.action === "voice_note") {
      if (party["status"] === "ended") {
        throw new ApiError(400, "PARTY_ENDED", "This watch party has already ended.");
      }
      if (!participants.some((p) => p.uid === user.uid)) {
        throw new ApiError(403, "NOT_IN_PARTY", "Join the watch party to send voice notes.");
      }
      await enforceRateLimit(fs, "party-voice:" + user.uid, { limit: 12, windowMs: 60_000 });
      const voice = checkVoiceNote(body.audio, body.audioMimeType, body.durationMs);
      const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await fs.setDoc(`watch_parties/${partyId}/voice/${msgId}`, {
        senderUid: user.uid,
        mimeType: voice.mimeType,
        audio: voice.audio,
        bytes: voice.bytes,
        durationMs: voice.durationMs,
        createdAt: now,
      });
      const chatMsg = {
        id: msgId,
        senderUid: user.uid,
        senderName: displayName(user.email),
        isHost,
        kind: "voice",
        message: "Voice note",
        voiceId: msgId,
        durationMs: voice.durationMs,
        createdAt: now,
      };
      await fs.setDoc(`watch_parties/${partyId}/chat/${msgId}`, chatMsg);
      await fs.patchDoc(`watch_parties/${partyId}`, { lastChatAt: now });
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

    // 9. CALL: free device-to-device video/voice. The server only passes the short
    // connection messages; the audio and video never go through it.
    const inRoom = (uid: string) => participants.some((p) => p.uid === uid);
    if (body.action === "call_state") {
      const hostMuted = await updateParticipants(fs, partyId, (list) => {
        const me = list.find((p) => p.uid === user.uid);
        if (!me) throw new ApiError(403, "NOT_IN_PARTY", "Join the watch party first.");
        if (body.inCall && !me["inCall"]) {
          const inCallCount = list.filter((p) => p["inCall"] === true).length;
          if (inCallCount >= MAX_CALL_PEOPLE) {
            throw new ApiError(
              409,
              "CALL_FULL",
              `The call is full (${MAX_CALL_PEOPLE} people). You can still watch and chat.`,
            );
          }
        }
        if (body.inCall !== undefined) me["inCall"] = body.inCall;
        if (body.micOn !== undefined) me["micOn"] = body.micOn && me["hostMuted"] !== true;
        if (body.camOn !== undefined) me["camOn"] = body.camOn;
        if (body.inCall) me["lastHeartbeat"] = now;
        if (body.inCall === false) {
          me["micOn"] = false;
          me["camOn"] = false;
        }
        return me["hostMuted"] === true;
      });
      return Response.json({ success: true, hostMuted });
    }

    if (body.action === "call_mute") {
      if (!isHost) throw new ApiError(403, "HOST_ONLY", "Only the host can mute others.");
      if (!body.targetUid || body.muted === undefined) {
        throw new ApiError(400, "MISSING_TARGET", "Choose who to mute.");
      }
      await updateParticipants(fs, partyId, (list) => {
        const target = list.find((p) => p.uid === body.targetUid);
        if (!target) throw new ApiError(400, "MISSING_TARGET", "Choose who to mute.");
        target["hostMuted"] = body.muted;
        if (body.muted) target["micOn"] = false;
      });
      return Response.json({ success: true });
    }

    // Free STUN always. A relay (Cloudflare TURN) only when the owner switched it on by
    // setting CALL_RELAY_ENABLED=true with a Cloudflare TURN key; otherwise calls stay free.
    if (body.action === "ice_servers") {
      if (!inRoom(user.uid)) {
        throw new ApiError(403, "NOT_IN_PARTY", "Join the watch party first.");
      }
      return Response.json({ iceServers: await callIceServers(), relay: callRelayEnabled() });
    }

    if (body.action === "signal") {
      if (!body.targetUid || !body.kind || !inRoom(user.uid) || !inRoom(body.targetUid)) {
        throw new ApiError(400, "INVALID_SIGNAL", "Both people must be in the room.");
      }
      await enforceRateLimit(fs, "party-signal:" + user.uid, {
        limit: 120,
        windowMs: 60_000,
      });
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await fs.setDoc(`watch_parties/${partyId}/inbox/${body.targetUid}/messages/${id}`, {
        from: user.uid,
        kind: body.kind,
        sdp: body.sdp ?? "",
        createdAt: now,
      });
      return Response.json({ success: true });
    }

    // 10. UP NEXT: anyone in the room can add a movie; the host (or anyone the host lets
    // control playback) plays it for everyone. Each viewer's stream restarts on the new
    // title at its normal price, billed the same way as before.
    if (body.action === "queue_add") {
      if (!inRoom(user.uid)) {
        throw new ApiError(403, "NOT_IN_PARTY", "Join the watch party first.");
      }
      if (!body.contentAssetId) {
        throw new ApiError(400, "MISSING_TITLE", "Choose a movie to add.");
      }
      const asset = await fs.getDoc("contentAssets/" + body.contentAssetId).catch(() => null);
      if (!asset || typeof asset["channelId"] !== "string") {
        throw new ApiError(404, "TITLE_NOT_FOUND", "This title could not be found.");
      }
      const queue = partyQueue(party);
      if (queue.length >= MAX_QUEUE) {
        throw new ApiError(400, "QUEUE_FULL", `Up next is full (${MAX_QUEUE} titles).`);
      }
      if (queue.some((item) => item.contentAssetId === body.contentAssetId)) {
        return Response.json({ success: true, queue });
      }
      const item: QueueItem = {
        id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        contentAssetId: body.contentAssetId,
        channelId: asset["channelId"],
        title: String(asset["title"] ?? "Untitled").slice(0, 200),
        posterUrl:
          typeof asset["posterUrl"] === "string"
            ? asset["posterUrl"]
            : typeof asset["thumbnailUrl"] === "string"
              ? asset["thumbnailUrl"]
              : null,
        contentRating: String(asset["ageRating"] ?? asset["contentRating"] ?? "G"),
        addedByUid: user.uid,
        addedByName: displayName(user.email),
        addedAt: now,
      };
      const next = [...queue, item];
      await fs.patchDoc(`watch_parties/${partyId}`, { queue: next, updatedAt: now });
      return Response.json({ success: true, queue: next });
    }

    if (body.action === "queue_remove") {
      const queue = partyQueue(party);
      const item = queue.find((q) => q.id === body.itemId);
      if (!item) return Response.json({ success: true, queue });
      if (!isHost && item.addedByUid !== user.uid) {
        throw new ApiError(403, "HOST_ONLY", "Only the host or the person who added it.");
      }
      const next = queue.filter((q) => q.id !== body.itemId);
      await fs.patchDoc(`watch_parties/${partyId}`, { queue: next, updatedAt: now });
      return Response.json({ success: true, queue: next });
    }

    if (body.action === "queue_play") {
      if (!canControlParty(party, user.uid)) {
        throw new ApiError(
          403,
          "CONTROL_NOT_ALLOWED",
          "The host has not given you control of playback.",
        );
      }
      const queue = partyQueue(party);
      const item = queue.find((q) => q.id === body.itemId);
      if (!item) throw new ApiError(404, "NOT_IN_QUEUE", "That title is no longer up next.");
      // Kids Safe Mode: an adult title cannot start while a protected viewer is in the room.
      if (RESTRICTED_RATINGS.some((r) => item.contentRating.toUpperCase().includes(r))) {
        const profiles = await Promise.all(
          participants.map((p) => fs.getDoc(`users/${String(p.uid)}`).catch(() => null)),
        );
        const hasKid = profiles.some((profile) =>
          Boolean(
            profile?.["isUnder18"] || profile?.["kidsModeLocked"] || profile?.["kidsModeActive"],
          ),
        );
        if (hasKid) {
          throw new ApiError(
            403,
            "AGE_RESTRICTED",
            "Someone in the room is in Kids Safe Mode, so this title can't play here.",
          );
        }
      }
      await fs.patchDoc(`watch_parties/${partyId}`, {
        contentAssetId: item.contentAssetId,
        targetId: item.contentAssetId,
        targetType: "movie",
        channelId: item.channelId,
        title: item.title,
        posterUrl: item.posterUrl,
        contentRating: item.contentRating,
        queue: queue.filter((q) => q.id !== item.id),
        currentTime: 0,
        playbackState: "paused",
        syncedAt: now,
        controlledBy: displayName(user.email),
        updatedAt: now,
      });
      return Response.json({ success: true, nowPlaying: item });
    }

    // 11. END (Host only)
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
}
