import { useEffect, useRef, useState, type FormEvent } from "react";
import { subscribeToParty } from "@/lib/watch-party-realtime";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Film,
  Maximize2,
  Minimize2,
  MessageSquare,
  Pause,
  Play,
  Radio,
  Send,
  Share2,
  Shield,
  Trash2,
  Tv2,
  UserCheck,
  UserX,
  Users,
  Volume2,
  VolumeX,
} from "lucide-react";
import { HlsVideo } from "@/components/HlsVideo";
import { WatchPartyCall, type CallMedia } from "@/components/WatchPartyCall";
import { TheaterRail, TheaterSpotlight, type TheaterTile } from "@/components/party/PartyTheater";
import { arrangeSides, moveUp, type TheaterSide } from "@/lib/party-theater-layout";
import { OpenInAppBanner } from "@/components/OpenInAppBanner";
import { WatchPartyUpNext, type PartyQueueItem } from "@/components/WatchPartyUpNext";
import { getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";
import { blockAuthor, confirmBlock } from "@/lib/user-blocks-client";
import { formatMinor } from "@/lib/money-format";
import { VoiceNotePlayer, VoiceNoteRecorder } from "@/components/party/VoiceNote";

interface Participant {
  uid: string;
  name: string;
  joinedAt: string;
  isHost?: boolean;
  inCall?: boolean;
  micOn?: boolean;
  camOn?: boolean;
  hostMuted?: boolean;
  lastHeartbeat?: string;
}

interface ChatMessage {
  id: string;
  senderUid: string;
  senderName: string;
  isHost: boolean;
  message: string;
  createdAt: string;
  kind?: "text" | "voice";
  voiceId?: string;
  durationMs?: number;
}

interface PartyState {
  id: string;
  roomCode: string;
  title: string;
  targetType: string;
  targetId: string;
  posterUrl: string | null;
  channelId?: string;
  contentAssetId?: string | null;
  controllerUids?: string[];
  everyoneControls?: boolean;
  controlledBy?: string;
  syncedAt?: string;
  /** Server clock when this state was read, to work out the room's live position. */
  serverNow?: string;
  sponsors?: Record<string, { payerUid: string; payerName: string; since: string }>;
  queue?: PartyQueueItem[];
  contentRating: string;
  maxParticipants: number;
  hostUid: string;
  hostName: string;
  playbackState: "playing" | "paused";
  currentTime: number;
  status: "active" | "ended";
  participants: Participant[];
  chatMessages: ChatMessage[];
  /** When the chat last changed; sent back so an unchanged chat is not downloaded again. */
  lastChatAt?: string;
  chatUnchanged?: boolean;
}

export const Route = createFileRoute("/watch-party/$partyId")({
  component: WatchPartyPage,
  head: () => ({
    meta: [
      { title: "Watch Party | BQ SQWAD TV" },
      { name: "description", content: "Watch together with synced playback and live chat." },
      { property: "og:title", content: "Join my Watch Party on BQ SQWAD TV" },
      {
        property: "og:description",
        content: "Watch movies, live TV, and shows together in real time.",
      },
      { property: "twitter:card", content: "summary_large_image" },
    ],
  }),
});

function WatchPartyPage() {
  const { partyId } = Route.useParams();
  const [token, setToken] = useState("");
  // People blocked from this page are hidden at once; the server hides them on every device.
  const [blockedSenders, setBlockedSenders] = useState<Set<string>>(() => new Set());
  const tokenForPollRef = useRef("");
  tokenForPollRef.current = token;
  // Fill the TV-shaped box by default, like the main player; double-tap or the button shows the whole picture.
  const [fillScreen, setFillScreen] = useState(true);
  // Party fullscreen: the movie in the middle, everyone's faces on the sides.
  const [theater, setTheater] = useState(false);
  const [callMedia, setCallMedia] = useState<CallMedia | null>(null);
  const [spotlight, setSpotlight] = useState<string | null>(null);
  const [sideOverrides, setSideOverrides] = useState<Record<string, TheaterSide>>({});
  const [tileOrder, setTileOrder] = useState<string[]>([]);
  const [peopleHidden, setPeopleHidden] = useState(false);
  const [theaterBar, setTheaterBar] = useState(true);
  const stageRef = useRef<HTMLDivElement | null>(null);
  // Pinch (or Ctrl + scroll on a computer) zooms the picture up to 4x, like the main player.
  const [videoZoom, setVideoZoom] = useState(1);
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  const [currentUid, setCurrentUid] = useState("");
  const currentUidRef = useRef("");
  currentUidRef.current = currentUid;
  const [party, setParty] = useState<PartyState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [chatMessage, setChatMessage] = useState("");
  const [chatSending, setChatSending] = useState(false);
  // Every guest watches on their own playback session, billed to their own wallet at the
  // title's normal rate. Nobody can watch on someone else's stream link.
  const [playbackUrl, setPlaybackUrl] = useState("");
  const [streamBusy, setStreamBusy] = useState(false);
  const [streamNote, setStreamNote] = useState("");
  const [needsTopUp, setNeedsTopUp] = useState(false);
  /** What this viewer's stream has cost so far, from the server's billing heartbeat. */
  const [billing, setBilling] = useState<{
    chargedMinor: number;
    balanceMinor: number | null;
    currency: string;
    paid: boolean;
  } | null>(null);
  /** Server clock minus this device's clock, so every viewer agrees on "now". */
  const clockOffsetRef = useRef(0);
  /** Set while the page itself moves the video, so that jump is not re-broadcast to the room. */
  const remoteSeekUntilRef = useRef(0);
  const sessionRef = useRef("");
  const leaseTokenRef = useRef("");
  const sequenceRef = useRef(0);
  const lastOwnSyncRef = useRef(0);
  const lastAppliedSyncRef = useRef("");
  const chatSinceRef = useRef<string | null>(null);
  const lastPresenceRef = useRef(Date.now());
  /** Whose wallet the current stream charges, so the room can switch it when that changes. */
  const payerRef = useRef("");
  const switchingRef = useRef(false);
  /** The title the current stream is for, so the room can follow the host to the next movie. */
  const streamTitleRef = useRef("");
  const pendingNewTitleRef = useRef(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  /** The newest room state, for timers that would otherwise see an old copy. */
  const latestPartyRef = useRef<PartyState | null>(null);
  latestPartyRef.current = party;
  const isHost = party ? party.hostUid === currentUid : false;
  const canControl =
    !!party &&
    !!currentUid &&
    (isHost ||
      party.everyoneControls === true ||
      (party.controllerUids ?? []).includes(currentUid));

  /** Remember how far this device's clock is from the server's. */
  function noteServerClock(data: { serverNow?: string }) {
    const server = data.serverNow ? Date.parse(data.serverNow) : Number.NaN;
    if (Number.isFinite(server)) clockOffsetRef.current = server - Date.now();
  }

  /**
   * Where the room is right now. The stored time is the moment of the last play/pause/seek;
   * while playing, the room has moved on since then, so add the time that has passed.
   * Using the stored time as-is pulled players back to the same scene again and again.
   */
  function roomPosition(state: Pick<PartyState, "currentTime" | "playbackState" | "syncedAt">) {
    const base = Number(state.currentTime) || 0;
    if (state.playbackState !== "playing" || !state.syncedAt) return base;
    const synced = Date.parse(state.syncedAt);
    if (!Number.isFinite(synced)) return base;
    const elapsed = (Date.now() + clockOffsetRef.current - synced) / 1000;
    // Ignore nonsense from a badly set clock rather than jumping far away.
    if (!(elapsed > 0) || elapsed > 6 * 60 * 60) return base;
    const v = videoRef.current;
    const end = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
    return Math.min(base + elapsed, end);
  }

  /** Move the video without telling the room about it (it is following the room). */
  function seekQuietly(video: HTMLVideoElement, seconds: number) {
    remoteSeekUntilRef.current = Date.now() + 2000;
    video.currentTime = Math.max(0, seconds);
  }

  function readBilling(result: Record<string, unknown>, paid?: boolean) {
    const currency = typeof result["currency"] === "string" ? result["currency"] : "NGN";
    const charged = Number(result["sessionTotalMinor"]);
    const balance = Number(result["walletBalanceMinor"]);
    setBilling((prev) => ({
      chargedMinor: Number.isFinite(charged) && charged >= 0 ? charged : (prev?.chargedMinor ?? 0),
      // Only show the balance when it is this viewer's own wallet.
      balanceMinor:
        payerRef.current === currentUidRef.current && Number.isFinite(balance) ? balance : null,
      currency,
      paid: paid ?? prev?.paid ?? true,
    }));
  }

  async function sessionApi(path: string, init: RequestInit = {}) {
    const fresh = (await restoreWebSession()) ?? token;
    if (fresh && fresh !== token) setToken(fresh);
    const response = await fetch(path, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(await getWebAuthHeaders(fresh)),
        ...(init.headers ?? {}),
      },
      cache: "no-store",
    });
    const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const code = String(result["error"] ?? result["code"] ?? "");
      if (response.status === 402 || /BALANCE|WALLET|FUNDS/i.test(code)) setNeedsTopUp(true);
      throw Object.assign(new Error(String(result["message"] ?? "Request failed.")), { code });
    }
    return result;
  }

  /**
   * Starts this viewer's own stream. With `resume`, it carries on from the same moment (used when
   * the payer changes), so the viewer never has to press anything.
   */
  async function startStream(options: { payOwn?: boolean; resume?: boolean } = {}) {
    if (!party?.channelId || (streamBusy && !options.resume)) return;
    const v = videoRef.current;
    const resumeAt = options.resume && v ? v.currentTime : null;
    const wasPlaying = options.resume && v ? !v.paused : false;
    setStreamBusy(true);
    if (!options.resume) setStreamNote("");
    setNeedsTopUp(false);
    try {
      const result = await sessionApi("/api/public/v1/sessions/start", {
        method: "POST",
        body: JSON.stringify({
          channelId: party.channelId,
          ...(party.contentAssetId ? { contentAssetId: party.contentAssetId } : {}),
          clientPlatform: "web",
          idempotencyKey: crypto.randomUUID(),
          watchPartyId: party.id,
          ...(options.payOwn ? { payOwn: true } : {}),
        }),
      });
      const id = String(result["sessionId"] ?? "");
      const url = String(result["playbackUrl"] ?? "");
      if (!id || !url) throw new Error("The stream could not be started.");
      sessionRef.current = id;
      sequenceRef.current = 0;
      leaseTokenRef.current = String(result["leaseToken"] ?? "");
      payerRef.current = String(result["payerUid"] ?? currentUid);
      streamTitleRef.current = String(party.contentAssetId ?? party.channelId ?? "");
      setPlaybackUrl(url);
      const paid =
        result["paidPlayback"] !== false &&
        (Number(result["ratePerMinuteExactMinor"]) > 0 || Number(result["ratePerMinuteMinor"]) > 0);
      readBilling({ ...result, sessionTotalMinor: 0 }, paid);
      const payerName =
        Object.values(party.sponsors ?? {}).find((s) => s.payerUid === payerRef.current)
          ?.payerName ?? "Someone";
      setStreamNote(
        !paid
          ? "Free to watch. No charges will be applied."
          : payerRef.current && payerRef.current !== currentUid
            ? `${payerName} is paying for your viewing.`
            : "You pay for your own viewing at this title's normal rate.",
      );
      // Join at the room's current moment, or carry on where this viewer was.
      setTimeout(() => {
        const video = videoRef.current;
        if (!video || !party) return;
        seekQuietly(video, resumeAt ?? roomPosition(latestPartyRef.current ?? party));
        if (resumeAt !== null ? wasPlaying : party.playbackState === "playing")
          video.play().catch(() => {});
      }, 600);
    } catch (err) {
      const code = (err as { code?: string }).code ?? "";
      if (options.resume) {
        // Nobody else is paying and the viewer's own wallet is empty: stop and ask for a top-up.
        setPlaybackUrl("");
        sessionRef.current = "";
        payerRef.current = "";
        setStreamNote(
          /BALANCE|FUNDS|WALLET/i.test(code)
            ? "Nobody is paying for you now and your wallet is empty. Top up to keep watching."
            : err instanceof Error
              ? err.message
              : "The stream stopped.",
        );
      } else {
        setStreamNote(err instanceof Error ? err.message : "The stream could not be started.");
      }
    } finally {
      setStreamBusy(false);
    }
  }

  /** Ends the current stream and starts a new one billed to the right wallet, at the same moment. */
  async function switchPayer(payOwn: boolean, note?: string) {
    if (switchingRef.current || !sessionRef.current) return;
    switchingRef.current = true;
    const old = sessionRef.current;
    sessionRef.current = "";
    if (note) setStreamNote(note);
    try {
      await sessionApi("/api/public/v1/sessions/" + encodeURIComponent(old) + "/end", {
        method: "POST",
      }).catch(() => {});
      await startStream({ payOwn, resume: true });
    } finally {
      switchingRef.current = false;
    }
  }

  // After the host moves the room to the next movie, start this viewer's stream of it.
  useEffect(() => {
    if (!pendingNewTitleRef.current || !party || party.status !== "active") return;
    pendingNewTitleRef.current = false;
    void startStream();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the room's title changes
  }, [party?.contentAssetId, party?.channelId]);

  // Keep this viewer's own playback session alive; the server bills from these.
  useEffect(() => {
    if (!playbackUrl) return;
    let inFlight = false;
    const beat = () => {
      const v = videoRef.current;
      if (!v || !sessionRef.current || inFlight) return;
      inFlight = true;
      const clientSequence = sequenceRef.current + 1;
      void sessionApi(
        "/api/public/v1/sessions/" + encodeURIComponent(sessionRef.current) + "/heartbeat",
        {
          method: "POST",
          body: JSON.stringify({
            clientSequence,
            playbackState: v.paused ? "paused" : "playing",
            playbackPositionMs: Math.max(0, Math.floor(v.currentTime * 1000)),
            leaseToken: leaseTokenRef.current,
          }),
        },
      )
        .then((result) => {
          sequenceRef.current = clientSequence;
          readBilling(result);
          if (typeof result["leaseToken"] === "string")
            leaseTokenRef.current = result["leaseToken"];
          if (result["switchToOwnWallet"] === true) {
            // The payer ran out of balance: carry on, on this viewer's own wallet.
            void switchPayer(true, String(result["message"] ?? "Switching to your own wallet."));
            return;
          }
          if (result["active"] === false) {
            setStreamNote(
              typeof result["message"] === "string"
                ? result["message"]
                : "Your stream stopped. Check your wallet balance, then start again.",
            );
            setPlaybackUrl("");
            sessionRef.current = "";
          }
        })
        .catch((err) => {
          // The payer stopped: carry on, on the viewer's own wallet, from the same moment.
          if ((err as { code?: string }).code === "SPONSOR_ENDED" && sessionRef.current) {
            void switchPayer(false, err instanceof Error ? err.message : undefined);
          }
          // Otherwise a missed beat is fine; the server lease lasts longer than one interval.
        })
        .finally(() => {
          inFlight = false;
        });
    };
    // Same rhythm as the watch page: a first beat after 5 s, then a debit every 30 s.
    const first = window.setTimeout(beat, 5000);
    const timer = window.setInterval(beat, 30000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restarts only with a new stream
  }, [playbackUrl]);

  // Settle the session when the viewer leaves the page.
  useEffect(() => {
    const end = () => {
      const id = sessionRef.current;
      if (!id || !token) return;
      sessionRef.current = "";
      void getWebAuthHeaders(token).then((headers) =>
        fetch("/api/public/v1/sessions/" + encodeURIComponent(id) + "/end", {
          method: "POST",
          headers,
          keepalive: true,
        }).catch(() => {}),
      );
    };
    window.addEventListener("pagehide", end);
    return () => {
      window.removeEventListener("pagehide", end);
      end();
    };
  }, [token]);

  // Initial load and session restore
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const idToken = await restoreWebSession();
        if (active && idToken) {
          setToken(idToken);
          // decode uid roughly or through headers
          try {
            const payload = JSON.parse(atob(idToken.split(".")[1] ?? ""));
            setCurrentUid(payload.user_id || payload.sub || "");
          } catch {
            // ignore
          }
        }

        const res = await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || data.error || "Failed to load watch party");

        if (active) {
          noteServerClock(data);
          setParty(data);
          chatSinceRef.current = typeof data.lastChatAt === "string" ? data.lastChatAt : null;
          lastAppliedSyncRef.current = String(data.syncedAt ?? "");
        }

        // Join room if authenticated
        if (idToken) {
          await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
            method: "POST",
            headers: await getWebAuthHeaders(idToken),
            body: JSON.stringify({ action: "join" }),
          });
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Error connecting to party");
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [partyId]);

  // Polling loop for party state sync & heartbeat
  useEffect(() => {
    if (!party || party.status === "ended") return;

    const tick = async () => {
      // A hidden tab does not need party updates; skipping them saves database reads.
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const since = chatSinceRef.current;
        const pollToken = tokenForPollRef.current;
        const res = await fetch(
          `/api/public/v1/watch-parties/${encodeURIComponent(partyId)}` +
            (since !== null ? `?chatSince=${encodeURIComponent(since)}` : ""),
          pollToken ? { headers: { authorization: `Bearer ${pollToken}` } } : undefined,
        );
        if (res.ok) {
          const data: PartyState = await res.json();
          noteServerClock(data);
          if (data.chatUnchanged) {
            setParty((prev) => ({ ...data, chatMessages: prev?.chatMessages ?? [] }));
          } else {
            setParty(data);
            chatSinceRef.current = typeof data.lastChatAt === "string" ? data.lastChatAt : null;
          }

          // The host played the next movie: end this stream and start the new title from the top.
          const nextTitle = String(data.contentAssetId ?? data.channelId ?? "");
          if (
            sessionRef.current &&
            streamTitleRef.current &&
            nextTitle !== streamTitleRef.current
          ) {
            const old = sessionRef.current;
            sessionRef.current = "";
            streamTitleRef.current = "";
            payerRef.current = "";
            setPlaybackUrl("");
            setStreamNote(`Now playing ${data.title}. Starting your stream…`);
            void sessionApi("/api/public/v1/sessions/" + encodeURIComponent(old) + "/end", {
              method: "POST",
            }).catch(() => {});
            pendingNewTitleRef.current = true;
          }

          // Someone started (or stopped) paying for this viewer mid-stream: switch the stream
          // to the right wallet straight away, without a restart.
          if (sessionRef.current && currentUidRef.current && !switchingRef.current) {
            const me = currentUidRef.current;
            const expected = data.sponsors?.[me]?.payerUid ?? me;
            if (payerRef.current && payerRef.current !== expected) {
              const name = data.sponsors?.[me]?.payerName;
              void switchPayer(
                false,
                expected === me
                  ? "Switching to your own wallet."
                  : `${name ?? "Someone"} is paying for you now.`,
              );
            }
          }

          // Follow whoever last played, paused or skipped, unless that was this viewer just now.
          const fresh = String(data.syncedAt ?? "");
          const ownRecent = Date.now() - lastOwnSyncRef.current < 4000;
          if (videoRef.current && !ownRecent && fresh !== lastAppliedSyncRef.current) {
            lastAppliedSyncRef.current = fresh;
            const v = videoRef.current;
            if (data.playbackState === "playing" && v.paused) {
              v.play().catch(() => {});
            } else if (data.playbackState === "paused" && !v.paused) {
              v.pause();
            }
            const target = roomPosition(data);
            if (Math.abs(v.currentTime - target) > 3) {
              seekQuietly(v, target);
            }
          }
        }

        // Presence only (who is in the room); billing runs on each viewer's own session.
        // The server only records it about once a minute, so the app only sends it that often.
        if (token && Date.now() - lastPresenceRef.current > 40_000) {
          lastPresenceRef.current = Date.now();
          await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
            method: "POST",
            headers: await getWebAuthHeaders(token),
            body: JSON.stringify({ action: "heartbeat" }),
          });
        }
      } catch {
        // Polling error silently handled
      }
    };

    // Instant updates: a Realtime ping makes this viewer fetch the new state at once.
    // While Realtime is connected the safety poll slows to every 15 seconds.
    let realtimeConnected = false;
    let lastRun = 0;
    let inFlight = false;
    const run = () => {
      if (inFlight) return;
      inFlight = true;
      lastRun = Date.now();
      void tick().finally(() => {
        inFlight = false;
      });
    };
    const interval = setInterval(() => {
      if (realtimeConnected && Date.now() - lastRun < 15_000) return;
      run();
    }, 5000);
    const unsubscribe = subscribeToParty(partyId, {
      onChanged: run,
      onStatus: (connected) => {
        realtimeConnected = connected;
      },
    });

    return () => {
      clearInterval(interval);
      unsubscribe();
    };
  }, [partyId, party?.status, token]);

  async function handleSetControl(targetUid: string, allow: boolean) {
    if (!isHost || !token) return;
    try {
      const res = await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
        method: "POST",
        headers: await getWebAuthHeaders(token),
        body: JSON.stringify({ action: "set_control", targetUid, canControl: allow }),
      });
      if (!res.ok) return;
      setParty((prev) => {
        if (!prev) return prev;
        if (targetUid === "*") return { ...prev, everyoneControls: allow };
        const current = prev.controllerUids ?? [];
        return {
          ...prev,
          controllerUids: allow
            ? Array.from(new Set([...current, targetUid]))
            : current.filter((uid) => uid !== targetUid),
        };
      });
    } catch {
      // control change error
    }
  }

  async function handleSponsor(targetUids: string[], pay: boolean) {
    if (!token || targetUids.length === 0) return;
    if (
      pay &&
      !confirm(
        targetUids.length === 1
          ? "Pay for this person's viewing from your wallet, at the normal rate, until you stop or the party ends?"
          : `Pay for ${targetUids.length} people's viewing from your wallet, at the normal rate, until you stop or the party ends?`,
      )
    )
      return;
    try {
      const res = await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
        method: "POST",
        headers: await getWebAuthHeaders(token),
        body: JSON.stringify({ action: pay ? "sponsor" : "unsponsor", targetUids }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.sponsors)
        setParty((prev) => (prev ? { ...prev, sponsors: data.sponsors } : prev));
      else if (!res.ok) alert(data.message || "That did not work. Try again.");
    } catch {
      // sponsor error
    }
  }

  async function handleHostPlayback(action: "play" | "pause", seekTime?: number) {
    if (!canControl || !token || !party) return;
    const time = seekTime !== undefined ? seekTime : videoRef.current?.currentTime || 0;
    lastOwnSyncRef.current = Date.now();
    try {
      const syncRes = await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
        method: "POST",
        headers: await getWebAuthHeaders(token),
        body: JSON.stringify({
          action: "sync",
          playbackState: action === "play" ? "playing" : "paused",
          currentTime: time,
        }),
      });
      const synced = (await syncRes.json().catch(() => ({}))) as { syncedAt?: string };
      // This device made this change, so it must not "catch up" to it later.
      if (typeof synced.syncedAt === "string") {
        lastAppliedSyncRef.current = synced.syncedAt;
        noteServerClock({ serverNow: synced.syncedAt });
      }
      setParty((prev) =>
        prev
          ? {
              ...prev,
              playbackState: action === "play" ? "playing" : "paused",
              currentTime: time,
              ...(typeof synced.syncedAt === "string" ? { syncedAt: synced.syncedAt } : {}),
            }
          : prev,
      );
      if (videoRef.current) {
        if (action === "play") videoRef.current.play().catch(() => {});
        else videoRef.current.pause();
      }
    } catch {
      // Sync error
    }
  }

  async function sendVoiceNote(note: { audio: string; mimeType: string; durationMs: number }) {
    if (!token) return;
    const res = await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
      method: "POST",
      headers: await getWebAuthHeaders(token),
      body: JSON.stringify({
        action: "voice_note",
        audio: note.audio,
        audioMimeType: note.mimeType,
        durationMs: Math.max(500, Math.round(note.durationMs)),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Could not send the voice note.");
    setParty((prev) =>
      prev ? { ...prev, chatMessages: [...(prev.chatMessages || []), data.message] } : prev,
    );
  }

  async function handleSendChat(e: FormEvent) {
    e.preventDefault();
    if (!chatMessage.trim() || !token || chatSending) return;
    setChatSending(true);
    try {
      const res = await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
        method: "POST",
        headers: await getWebAuthHeaders(token),
        body: JSON.stringify({ action: "chat", message: chatMessage.trim() }),
      });
      if (res.ok) {
        const data = await res.json();
        setParty((prev) =>
          prev ? { ...prev, chatMessages: [...(prev.chatMessages || []), data.message] } : prev,
        );
        setChatMessage("");
      }
    } finally {
      setChatSending(false);
    }
  }

  async function handleKick(targetUid: string) {
    if (!isHost || !token) return;
    if (!confirm("Are you sure you want to remove this participant?")) return;
    try {
      await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
        method: "POST",
        headers: await getWebAuthHeaders(token),
        body: JSON.stringify({ action: "kick", targetUid }),
      });
      setParty((prev) =>
        prev
          ? {
              ...prev,
              participants: prev.participants.filter((p) => p.uid !== targetUid),
            }
          : prev,
      );
    } catch {
      // kick error
    }
  }

  async function handleEndParty() {
    if (!isHost || !token) return;
    if (!confirm("End this watch party for all participants?")) return;
    try {
      await fetch(`/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`, {
        method: "POST",
        headers: await getWebAuthHeaders(token),
        body: JSON.stringify({ action: "end" }),
      });
      setParty((prev) => (prev ? { ...prev, status: "ended" } : prev));
    } catch {
      // end error
    }
  }

  function copyShareLink() {
    if (!party) return;
    const shareUrl = `${window.location.origin}/watch-party/${party.id}?code=${party.roomCode}`;
    navigator.clipboard.writeText(shareUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    });
  }

  // Everyone in the room gets a tile: their live camera when it is on, their initial otherwise.
  const theaterTiles: TheaterTile[] = (party?.participants ?? []).map((p) => {
    const isMe = p.uid === currentUid;
    const inCall = isMe ? !!callMedia?.inCall : !!p.inCall;
    return {
      uid: p.uid,
      name: p.name || "Viewer",
      isMe,
      isHost: p.uid === party?.hostUid,
      stream: isMe ? (callMedia?.local ?? null) : (callMedia?.remote[p.uid] ?? null),
      camOn: isMe ? !!callMedia?.camOn : p.camOn !== false,
      micOn: isMe ? callMedia?.micOn !== false : p.micOn !== false,
      inCall,
    };
  });
  // People in the call come first so live faces take the best places.
  const tileIds = [
    ...theaterTiles.filter((t) => t.inCall).map((t) => t.uid),
    ...theaterTiles.filter((t) => !t.inCall).map((t) => t.uid),
  ];
  const theaterSides = arrangeSides(tileIds, sideOverrides, tileOrder);
  const tileById = new Map(theaterTiles.map((t) => [t.uid, t]));
  const theaterLeft = theaterSides.left.map((id) => tileById.get(id)!).filter(Boolean);
  const theaterRight = theaterSides.right.map((id) => tileById.get(id)!).filter(Boolean);
  const spotlightTile = spotlight ? (tileById.get(spotlight) ?? null) : null;
  const spotlightSide: TheaterSide | null = !spotlightTile
    ? null
    : theaterSides.left.includes(spotlightTile.uid)
      ? "left"
      : "right";
  const toggleSpotlight = (uid: string) => setSpotlight((cur) => (cur === uid ? null : uid));
  const swapSide = (uid: string) =>
    setSideOverrides((prev) => ({
      ...prev,
      [uid]: theaterSides.left.includes(uid) ? "right" : "left",
    }));

  // Real fullscreen, turned sideways on phones where the browser allows it.
  useEffect(() => {
    if (!theater) return;
    const el = stageRef.current;
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (o: string) => Promise<void>;
    };
    void (async () => {
      try {
        if (el && !document.fullscreenElement && el.requestFullscreen) await el.requestFullscreen();
        await orientation?.lock?.("landscape");
      } catch {
        // iPhone Safari and some desktops refuse; the stage still covers the whole window.
      }
    })();
    const onChange = () => {
      if (!document.fullscreenElement) setTheater(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setTheater(false);
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      try {
        orientation?.unlock?.();
      } catch {
        /* not supported */
      }
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, [theater]);

  // The Exit / Hide people buttons fade after a few seconds; faces stay on screen.
  useEffect(() => {
    if (!theater || !theaterBar) return;
    const t = setTimeout(() => setTheaterBar(false), 4000);
    return () => clearTimeout(t);
  }, [theater, theaterBar]);

  // Forget a spotlight on someone who has left.
  const spotlightGone = !!spotlight && !tileById.has(spotlight);
  useEffect(() => {
    if (spotlightGone) setSpotlight(null);
  }, [spotlightGone]);

  if (loading) {
    return (
      <main className="keep-dark min-h-screen bg-[#020817] flex items-center justify-center text-white p-4">
        <p className="text-cyan-400 animate-pulse text-sm">Connecting to Watch Party…</p>
      </main>
    );
  }

  if (error || !party) {
    return (
      <main className="keep-dark min-h-screen bg-[#020817] flex flex-col items-center justify-center text-white p-4">
        <div className="max-w-md w-full bg-slate-900/80 border border-red-500/30 rounded-2xl p-6 text-center">
          <p className="text-red-400 font-bold mb-4">{error || "Watch party unavailable."}</p>
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-cyan-400 text-sm font-semibold hover:underline"
          >
            <ArrowLeft size={16} /> Return to Home
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="keep-dark min-h-screen bg-[#020817] text-white flex flex-col">
      {/* Top Header */}
      <header className="h-14 border-b border-white/10 px-4 flex items-center justify-between bg-black/40 backdrop-blur sticky top-0 z-20">
        <div className="flex items-center gap-3">
          <Link to="/" className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-white/5">
            <ArrowLeft size={18} />
          </Link>
          <div>
            <h1 className="text-sm font-bold truncate max-w-xs sm:max-w-md flex items-center gap-2">
              <span>{party.title}</span>
              <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-cyan-400/10 text-cyan-400 border border-cyan-400/20">
                {party.targetType}
              </span>
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Room Code Badge */}
          <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 px-2.5 py-1 rounded-xl text-xs">
            <span className="text-slate-400">Code:</span>
            <span className="font-mono font-bold text-cyan-400 tracking-wider">
              {party.roomCode}
            </span>
            <button
              onClick={copyShareLink}
              title="Copy Share Link"
              className="ml-1 text-slate-400 hover:text-white transition"
            >
              {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
            </button>
          </div>

          <button
            onClick={copyShareLink}
            className="hidden sm:flex items-center gap-1.5 bg-cyan-400 text-[#020817] px-3 py-1 rounded-xl text-xs font-bold hover:bg-cyan-300 transition"
          >
            <Share2 size={13} />
            <span>{copied ? "Copied Link!" : "Invite Friends"}</span>
          </button>

          {isHost && party.status === "active" && (
            <button
              onClick={handleEndParty}
              className="bg-red-500/10 border border-red-500/30 text-red-400 px-3 py-1 rounded-xl text-xs font-semibold hover:bg-red-500/20 transition"
            >
              End Room
            </button>
          )}
        </div>
      </header>
      <OpenInAppBanner
        appPath={`party/${encodeURIComponent(party.id)}`}
        label="Watch with the room in the BQ SQWAD TV app."
      />

      {/* Main Grid: Player on left, Party Sidebar on right */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-3 xl:grid-cols-4 overflow-hidden">
        {/* Left: Player & Sync Controls */}
        <section className="lg:col-span-2 xl:col-span-3 flex flex-col bg-black border-b lg:border-b-0 lg:border-r border-white/10">
          <div
            ref={stageRef}
            className={
              theater
                ? "fixed inset-0 z-[70] flex bg-black landscape:flex-row portrait:flex-col"
                : "contents"
            }
          >
            {theater && !peopleHidden ? (
              <TheaterRail
                side="left"
                tiles={theaterLeft}
                spotlight={spotlight}
                onSpotlight={toggleSpotlight}
                onSwapSide={swapSide}
                onMoveUp={(uid) => setTileOrder((o) => moveUp(o, theaterSides.left, uid))}
              />
            ) : null}
            {theater && !peopleHidden && spotlightSide === "left" ? (
              <TheaterSpotlight tile={spotlightTile} onClose={() => setSpotlight(null)} />
            ) : null}
            <div
              className={`relative bg-slate-950 flex items-center justify-center overflow-hidden ${theater ? "h-full min-h-0 min-w-0 flex-1" : "aspect-video w-full"}`}
              onClick={() => {
                if (theater) setTheaterBar(true);
              }}
              // Lets the page scroll with one finger but stops the browser zooming the whole page on a pinch.
              style={{ touchAction: "pan-x pan-y" }}
              onWheel={(event) => {
                if (!event.ctrlKey || !playbackUrl) return;
                setVideoZoom((zoom) =>
                  Math.min(4, Math.max(1, zoom * (event.deltaY < 0 ? 1.1 : 0.9))),
                );
              }}
              onTouchStart={(event) => {
                if (event.touches.length !== 2 || !playbackUrl) return;
                const [a, b] = [event.touches[0]!, event.touches[1]!];
                pinchRef.current = {
                  distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
                  zoom: videoZoom,
                };
              }}
              onTouchMove={(event) => {
                const start = pinchRef.current;
                if (!start || event.touches.length !== 2 || start.distance === 0) return;
                const [a, b] = [event.touches[0]!, event.touches[1]!];
                const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
                setVideoZoom(Math.min(4, Math.max(1, (start.zoom * distance) / start.distance)));
              }}
              onTouchEnd={() => {
                pinchRef.current = null;
              }}
              onTouchCancel={() => {
                pinchRef.current = null;
              }}
            >
              {playbackUrl ? (
                <HlsVideo
                  statsKind="party"
                  ref={videoRef}
                  src={playbackUrl}
                  poster={party.posterUrl || undefined}
                  controls={canControl}
                  controlsList="nofullscreen"
                  playsInline
                  className={`w-full h-full transition-transform duration-150 ${fillScreen ? "object-cover" : "object-contain"}`}
                  style={{ transform: videoZoom > 1 ? `scale(${videoZoom})` : undefined }}
                  onDoubleClick={() => {
                    setFillScreen((fill) => !fill);
                    setVideoZoom(1);
                  }}
                  onPlay={() => {
                    if (canControl && party.playbackState !== "playing") handleHostPlayback("play");
                  }}
                  onPause={() => {
                    if (canControl && party.playbackState !== "paused") handleHostPlayback("pause");
                  }}
                  onSeeked={() => {
                    // A jump the page made to follow the room is not a new seek by this viewer.
                    if (Date.now() < remoteSeekUntilRef.current) return;
                    if (canControl && Date.now() - lastOwnSyncRef.current > 1500)
                      handleHostPlayback(
                        party.playbackState === "playing" ? "play" : "pause",
                        videoRef.current?.currentTime,
                      );
                  }}
                />
              ) : (
                <div className="flex flex-col items-center gap-3 px-6 text-center">
                  {!token ? (
                    <>
                      <p className="text-sm text-slate-300">Sign in to watch with the room.</p>
                      <a
                        href={`/account?next=${encodeURIComponent(`/watch-party/${partyId}`)}`}
                        className="rounded-xl bg-cyan-400 px-4 py-2 text-xs font-bold text-[#020817] hover:bg-cyan-300"
                      >
                        Sign in
                      </a>
                    </>
                  ) : party.status === "ended" ? (
                    <p className="text-sm text-slate-400">This watch party has ended.</p>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void startStream()}
                        disabled={streamBusy || !party.channelId}
                        className="flex items-center gap-2 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-bold text-[#020817] hover:bg-cyan-300 disabled:opacity-50"
                      >
                        <Play size={15} /> {streamBusy ? "Starting…" : "Start watching"}
                      </button>
                      {!party.channelId ? (
                        <p className="text-xs text-slate-400">
                          This room was made before shared rooms changed. Ask the host for a new
                          link.
                        </p>
                      ) : null}
                    </>
                  )}
                  {streamNote ? <p className="text-xs text-slate-300">{streamNote}</p> : null}
                  {needsTopUp ? (
                    <Link
                      to="/wallet"
                      className="text-xs font-semibold text-cyan-400 hover:underline"
                    >
                      Top up your wallet
                    </Link>
                  ) : null}
                </div>
              )}
              {playbackUrl ? (
                <button
                  type="button"
                  onClick={() => {
                    setFillScreen((fill) => !fill);
                    setVideoZoom(1);
                  }}
                  aria-label={fillScreen ? "Fit the whole picture" : "Fill the screen"}
                  className="absolute right-3 top-3 z-10 rounded-md bg-black/60 px-2.5 py-1 text-xs font-semibold text-white hover:bg-black/80"
                >
                  {fillScreen ? "Fit" : "Fill"}
                </button>
              ) : null}
              {playbackUrl && !theater ? (
                <button
                  type="button"
                  onClick={() => setTheater(true)}
                  aria-label="Party fullscreen"
                  className="absolute bottom-14 right-3 z-10 flex items-center gap-1.5 rounded-md bg-black/60 px-2.5 py-1 text-xs font-semibold text-white hover:bg-black/80"
                >
                  <Maximize2 size={13} /> Party fullscreen
                </button>
              ) : null}
              {theater && theaterBar ? (
                <div className="absolute left-3 top-3 z-20 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setTheater(false);
                    }}
                    className="flex items-center gap-1.5 rounded-md bg-black/70 px-2.5 py-1 text-xs font-semibold text-white hover:bg-black/90"
                    aria-label="Leave party fullscreen"
                  >
                    <Minimize2 size={13} /> Exit
                  </button>
                  {theaterTiles.length > 0 ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPeopleHidden((h) => !h);
                      }}
                      className="flex items-center gap-1.5 rounded-md bg-black/70 px-2.5 py-1 text-xs font-semibold text-white hover:bg-black/90"
                    >
                      {peopleHidden ? <Users size={13} /> : <UserX size={13} />}
                      {peopleHidden ? `Show people (${theaterTiles.length})` : "Hide people"}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Non-host synced state overlay */}
              {!canControl && (
                <div className="absolute top-3 left-3 bg-black/60 backdrop-blur border border-white/10 px-2.5 py-1 rounded-lg text-xs flex items-center gap-1.5 text-cyan-300">
                  <span className="size-2 rounded-full bg-cyan-400 animate-ping" />
                  Synced with {party.controlledBy || `host (${party.hostName})`}
                </div>
              )}
            </div>
            {theater && !peopleHidden && spotlightSide === "right" ? (
              <TheaterSpotlight tile={spotlightTile} onClose={() => setSpotlight(null)} />
            ) : null}
            {theater && !peopleHidden ? (
              <TheaterRail
                side="right"
                tiles={theaterRight}
                spotlight={spotlight}
                onSpotlight={toggleSpotlight}
                onSwapSide={swapSide}
                onMoveUp={(uid) => setTileOrder((o) => moveUp(o, theaterSides.right, uid))}
              />
            ) : null}
          </div>

          {/* Sync / Controls Bar */}
          <div className="p-4 bg-slate-900/50 border-t border-white/5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {canControl ? (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() =>
                      handleHostPlayback(party.playbackState === "playing" ? "pause" : "play")
                    }
                    className="flex items-center gap-2 bg-cyan-400 text-[#020817] px-4 py-2 rounded-xl text-xs font-bold hover:bg-cyan-300 transition"
                  >
                    {party.playbackState === "playing" ? <Pause size={15} /> : <Play size={15} />}
                    <span>
                      {party.playbackState === "playing" ? "Pause for All" : "Play for All"}
                    </span>
                  </button>
                  <span className="text-xs text-slate-400">
                    {isHost
                      ? "You control playback for the room"
                      : "The host let you control playback for the room"}
                  </span>
                </div>
              ) : (
                <div className="text-xs text-slate-400 flex items-center gap-2">
                  <span>Playback mode:</span>
                  <span className="font-semibold text-white capitalize">{party.playbackState}</span>
                </div>
              )}
            </div>

            {/* Each viewer pays for their own stream */}
            <div className="flex items-center gap-2 bg-white/5 border border-white/10 px-3 py-1.5 rounded-xl text-xs">
              <Clock size={14} className="text-cyan-400" />
              <span className="text-slate-300">
                {playbackUrl
                  ? streamNote || "Your viewing is billed to your own wallet."
                  : "Each viewer pays from their own wallet at the normal rate."}
                {playbackUrl && billing?.paid ? (
                  <span className="ml-2 font-semibold text-white">
                    Charged so far: {formatMinor(billing.chargedMinor, billing.currency)}
                    {billing.balanceMinor !== null
                      ? ` · Wallet: ${formatMinor(billing.balanceMinor, billing.currency)}`
                      : ""}
                  </span>
                ) : null}
              </span>
            </div>
          </div>
          {token && currentUid && party.status === "active" ? (
            <WatchPartyCall
              partyId={partyId}
              currentUid={currentUid}
              isHost={isHost}
              participants={party.participants ?? []}
              onMedia={setCallMedia}
              post={async (body) => {
                const fresh = (await restoreWebSession()) ?? token;
                const res = await fetch(
                  `/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`,
                  {
                    method: "POST",
                    headers: await getWebAuthHeaders(fresh),
                    body: JSON.stringify(body),
                  },
                );
                const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
                if (!res.ok) throw new Error(String(data["message"] ?? "Request failed."));
                return data;
              }}
            />
          ) : null}
          {token && currentUid && party.status === "active" ? (
            <WatchPartyUpNext
              queue={party.queue ?? []}
              currentTitle={{
                id: party.contentAssetId ?? null,
                title: party.title,
                posterUrl: party.posterUrl,
              }}
              canControl={canControl}
              isHost={isHost}
              currentUid={currentUid}
              post={async (body) => {
                const fresh = (await restoreWebSession()) ?? token;
                const res = await fetch(
                  `/api/public/v1/watch-parties/${encodeURIComponent(partyId)}`,
                  {
                    method: "POST",
                    headers: await getWebAuthHeaders(fresh),
                    body: JSON.stringify(body),
                  },
                );
                const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
                if (!res.ok) throw new Error(String(data["message"] ?? "Request failed."));
                if (Array.isArray(data["queue"])) {
                  const queue = data["queue"] as PartyQueueItem[];
                  setParty((prev) => (prev ? { ...prev, queue } : prev));
                }
                return data;
              }}
            />
          ) : null}
        </section>

        {/* Right: Sidebar with Participants & Live Chat */}
        <aside className="flex flex-col bg-[#050b18] overflow-hidden h-[500px] lg:h-auto">
          {/* Participants bar */}
          <div className="p-3 border-b border-white/10 bg-slate-900/40">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Users size={14} />
                <span>
                  Party Watchers ({party.participants?.length || 0}/{party.maxParticipants})
                </span>
              </h2>
              <span className="text-[10px] text-cyan-400">{party.contentRating} rated</span>
            </div>
            {token && party.status === "active" ? (
              <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
                {(() => {
                  const others = (party.participants ?? [])
                    .map((p) => p.uid)
                    .filter((uid) => uid !== currentUid && !party.sponsors?.[uid]);
                  const mine = Object.entries(party.sponsors ?? {})
                    .filter(([, v]) => v.payerUid === currentUid)
                    .map(([uid]) => uid);
                  return (
                    <>
                      {others.length > 0 ? (
                        <button
                          onClick={() => handleSponsor(others, true)}
                          className="rounded-lg border border-amber-400/30 px-2 py-0.5 text-amber-200 hover:bg-amber-400/10"
                        >
                          Pay for everyone else
                        </button>
                      ) : null}
                      {mine.length > 0 ? (
                        <span>
                          You pay for {mine.length} {mine.length === 1 ? "person" : "people"} ·{" "}
                          <button
                            onClick={() => handleSponsor(mine, false)}
                            className="underline text-amber-300"
                          >
                            Stop all
                          </button>
                        </span>
                      ) : null}
                      {party.sponsors?.[currentUid] ? (
                        <span>
                          {party.sponsors[currentUid]!.payerName} pays for you ·{" "}
                          <button
                            onClick={() => handleSponsor([currentUid], false)}
                            className="underline text-amber-300"
                          >
                            Pay myself
                          </button>
                        </span>
                      ) : null}
                    </>
                  );
                })()}
              </div>
            ) : null}
            {isHost ? (
              <label className="mb-2 flex items-center gap-2 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={party.everyoneControls === true}
                  onChange={(e) => handleSetControl("*", e.target.checked)}
                />
                Everyone can play, pause and skip
              </label>
            ) : null}

            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {party.participants?.map((p) => (
                <div
                  key={p.uid}
                  className="flex items-center gap-1.5 bg-white/5 border border-white/10 px-2 py-0.5 rounded-lg text-xs"
                >
                  <span className="size-1.5 rounded-full bg-emerald-400" />
                  <span className="font-medium truncate max-w-[90px]">{p.name}</span>
                  {!p.isHost &&
                  (party.everyoneControls || (party.controllerUids ?? []).includes(p.uid)) ? (
                    <span className="text-[9px] bg-emerald-400/20 text-emerald-300 px-1 rounded">
                      Controls
                    </span>
                  ) : null}
                  {party.sponsors?.[p.uid] ? (
                    <span
                      className="text-[9px] bg-amber-400/20 text-amber-200 px-1 rounded"
                      title={`${party.sponsors[p.uid]!.payerName} pays for this viewer`}
                    >
                      {party.sponsors[p.uid]!.payerUid === currentUid
                        ? "You pay"
                        : `Paid by ${party.sponsors[p.uid]!.payerName}`}
                    </span>
                  ) : null}
                  {token && p.uid !== currentUid && party.status === "active" ? (
                    party.sponsors?.[p.uid]?.payerUid === currentUid ? (
                      <button
                        onClick={() => handleSponsor([p.uid], false)}
                        title="Stop paying for this viewer"
                        className="text-[9px] text-amber-300 hover:text-amber-200 underline ml-0.5"
                      >
                        Stop
                      </button>
                    ) : !party.sponsors?.[p.uid] ? (
                      <button
                        onClick={() => handleSponsor([p.uid], true)}
                        title="Pay for this viewer's watching"
                        className="text-[9px] text-amber-300 hover:text-amber-200 underline ml-0.5"
                      >
                        Pay for
                      </button>
                    ) : null
                  ) : null}
                  {isHost && !p.isHost && !party.everyoneControls ? (
                    <button
                      onClick={() =>
                        handleSetControl(p.uid, !(party.controllerUids ?? []).includes(p.uid))
                      }
                      title={
                        (party.controllerUids ?? []).includes(p.uid)
                          ? "Take back playback control"
                          : "Let them play, pause and skip for everyone"
                      }
                      className="text-cyan-300 hover:text-cyan-200 ml-0.5"
                    >
                      {(party.controllerUids ?? []).includes(p.uid) ? (
                        <UserX size={11} />
                      ) : (
                        <UserCheck size={11} />
                      )}
                    </button>
                  ) : null}
                  {p.isHost && (
                    <span className="text-[9px] bg-cyan-400/20 text-cyan-300 px-1 rounded">
                      Host
                    </span>
                  )}
                  {isHost && !p.isHost && (
                    <button
                      onClick={() => handleKick(p.uid)}
                      title="Kick participant"
                      className="text-red-400 hover:text-red-300 ml-0.5"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Live Chat Messages */}
          <div className="flex-1 p-3 overflow-y-auto space-y-2 flex flex-col">
            <div className="text-center my-2">
              <span className="text-[11px] text-slate-500 bg-white/5 px-2.5 py-1 rounded-full">
                Welcome to {party.title} Watch Party!
              </span>
            </div>

            {party.chatMessages
              ?.filter((msg) => !blockedSenders.has(msg.senderUid))
              .map((msg) => (
                <div
                  key={msg.id}
                  className={`text-xs p-2 rounded-xl max-w-[85%] ${
                    msg.senderUid === currentUid
                      ? "bg-cyan-500/20 border border-cyan-500/30 self-end text-cyan-100"
                      : "bg-white/5 border border-white/10 self-start text-slate-200"
                  }`}
                >
                  <div className="flex items-center gap-1 mb-0.5 text-[10px] text-slate-400 font-bold">
                    <span>{msg.senderName}</span>
                    {msg.isHost && <span className="text-[9px] text-cyan-400">★ Host</span>}
                    {msg.senderUid !== currentUid && token ? (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!confirmBlock(msg.senderName)) return;
                          try {
                            await blockAuthor("party_chat", msg.id, partyId);
                            setBlockedSenders((prev) => new Set(prev).add(msg.senderUid));
                          } catch (err) {
                            window.alert(err instanceof Error ? err.message : "Could not block.");
                          }
                        }}
                        className="ml-auto rounded px-1.5 py-0.5 text-[9px] font-semibold text-red-300 hover:bg-red-500/20"
                        aria-label={`Block ${msg.senderName}`}
                      >
                        Block
                      </button>
                    ) : null}
                  </div>
                  {msg.kind === "voice" && msg.voiceId ? (
                    <VoiceNotePlayer
                      partyId={partyId}
                      voiceId={msg.voiceId}
                      durationMs={msg.durationMs ?? 0}
                      token={token}
                      mine={msg.senderUid === currentUid}
                    />
                  ) : (
                    <p className="break-words leading-relaxed">{msg.message}</p>
                  )}
                </div>
              ))}
          </div>

          {/* Chat Input */}
          <form
            onSubmit={handleSendChat}
            className="p-3 border-t border-white/10 bg-slate-900/60 flex gap-2"
          >
            <input
              type="text"
              value={chatMessage}
              onChange={(e) => setChatMessage(e.target.value)}
              placeholder="Chat with the room…"
              className="flex-1 bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
            />
            <VoiceNoteRecorder disabled={!token} onSend={sendVoiceNote} />
            <button
              type="submit"
              disabled={!chatMessage.trim() || chatSending}
              className="bg-cyan-400 text-[#020817] p-2 rounded-xl disabled:opacity-40 hover:bg-cyan-300 transition"
            >
              <Send size={15} />
            </button>
          </form>
        </aside>
      </div>
    </main>
  );
}
