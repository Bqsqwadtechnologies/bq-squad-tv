import { useEffect, useRef, useState } from "react";
import { subscribeToParty } from "@/lib/watch-party-realtime";
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff, Volume2, VolumeX } from "lucide-react";

/**
 * Free video and voice calls for a watch party. Devices connect straight to each other
 * (no paid relay server), so it works best for up to six people. The server only passes
 * the short connection messages; the audio and video never go through it.
 */

export interface CallParticipant {
  uid: string;
  name: string;
  inCall?: boolean;
  micOn?: boolean;
  camOn?: boolean;
  hostMuted?: boolean;
  lastHeartbeat?: string;
}

interface Props {
  partyId: string;
  currentUid: string;
  isHost: boolean;
  participants: CallParticipant[];
  post: (body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Shares the live pictures with party fullscreen, which shows them around the movie. */
  onMedia?: (media: CallMedia) => void;
}

export interface CallMedia {
  inCall: boolean;
  local: MediaStream | null;
  camOn: boolean;
  micOn: boolean;
  remote: Record<string, MediaStream>;
}

const FREE_ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];
/** Replaced on joining a call; includes a relay only when the owner switched it on. */
let ICE_SERVERS: RTCIceServer[] = FREE_ICE_SERVERS;
const MAX_VIDEO_BITRATE = 350_000;

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") done();
    };
    pc.addEventListener("icegatheringstatechange", check);
    setTimeout(done, 3000);
  });
}

function RemoteTile({
  stream,
  name,
  muted,
  camOn,
}: {
  stream: MediaStream;
  name: string;
  muted: boolean;
  camOn: boolean;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return (
    <div className="relative aspect-video overflow-hidden rounded-xl bg-slate-800">
      <video ref={ref} autoPlay playsInline muted={muted} className="h-full w-full object-cover" />
      {!camOn ? (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-800 text-lg font-bold text-slate-300">
          {name.slice(0, 1).toUpperCase()}
        </div>
      ) : null}
      <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px]">
        {name}
      </span>
    </div>
  );
}

export function WatchPartyCall({
  partyId,
  currentUid,
  isHost,
  participants,
  post,
  onMedia,
}: Props) {
  const [inCall, setInCall] = useState(false);
  const [joining, setJoining] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(false);
  const [hasVideo, setHasVideo] = useState(false);
  const [remote, setRemote] = useState<Record<string, MediaStream>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [mutedForMe, setMutedForMe] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState("");
  const localRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const pcs = useRef(new Map<string, RTCPeerConnection>());
  const postRef = useRef(post);
  postRef.current = post;

  const me = participants.find((p) => p.uid === currentUid);
  const hostMutedMe = me?.hostMuted === true;

  // A host mute turns this viewer's microphone off.
  useEffect(() => {
    if (!hostMutedMe || !localRef.current) return;
    localRef.current.getAudioTracks().forEach((t) => (t.enabled = false));
    setMicOn(false);
    setNote("The host muted your microphone.");
  }, [hostMutedMe]);

  function closePeer(uid: string) {
    pcs.current.get(uid)?.close();
    pcs.current.delete(uid);
    setRemote((prev) => {
      const next = { ...prev };
      delete next[uid];
      return next;
    });
  }

  function makePeer(uid: string): RTCPeerConnection {
    closePeer(uid);
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const local = localRef.current;
    local?.getTracks().forEach((track) => {
      const sender = pc.addTrack(track, local);
      if (track.kind === "video") {
        const params = sender.getParameters();
        params.encodings = [{ ...(params.encodings?.[0] ?? {}), maxBitrate: MAX_VIDEO_BITRATE }];
        void sender.setParameters(params).catch(() => {});
      }
    });
    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      setRemote((prev) => ({ ...prev, [uid]: stream }));
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") setFailed((prev) => ({ ...prev, [uid]: true }));
      if (pc.connectionState === "connected") setFailed((prev) => ({ ...prev, [uid]: false }));
    };
    pcs.current.set(uid, pc);
    return pc;
  }

  async function callPeer(uid: string) {
    const pc = makePeer(uid);
    const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
    await pc.setLocalDescription(offer);
    await waitForIce(pc);
    await postRef.current({
      action: "signal",
      targetUid: uid,
      kind: "offer",
      sdp: pc.localDescription?.sdp ?? "",
    });
  }

  async function handleMessage(msg: { from: string; kind: string; sdp: string }) {
    if (msg.kind === "bye") return closePeer(msg.from);
    if (msg.kind === "offer") {
      const pc = makePeer(msg.from);
      await pc.setRemoteDescription({ type: "offer", sdp: msg.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIce(pc);
      await postRef.current({
        action: "signal",
        targetUid: msg.from,
        kind: "answer",
        sdp: pc.localDescription?.sdp ?? "",
      });
      return;
    }
    if (msg.kind === "answer") {
      const pc = pcs.current.get(msg.from);
      if (pc && pc.signalingState === "have-local-offer") {
        await pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
      }
    }
  }

  // While in the call: pick up connection messages and connect to everyone else in it.
  const participantsRef = useRef(participants);
  participantsRef.current = participants;
  useEffect(() => {
    if (!inCall) return;
    let stopped = false;
    let lastMessageAt = Date.now();
    let settled = false;
    const tick = async () => {
      try {
        const result = await postRef.current({ action: "signals" });
        const messages = Array.isArray(result["messages"])
          ? (result["messages"] as Array<{ from: string; kind: string; sdp: string }>)
          : [];
        if (messages.length > 0) lastMessageAt = Date.now();
        for (const msg of messages) await handleMessage(msg).catch(() => {});
        const fresh = Date.now() - 90_000;
        const peers = participantsRef.current.filter(
          (p) =>
            p.uid !== currentUid &&
            p.inCall &&
            (!p.lastHeartbeat || Date.parse(p.lastHeartbeat) > fresh),
        );
        const wanted = new Set(peers.map((p) => p.uid));
        for (const uid of Array.from(pcs.current.keys())) if (!wanted.has(uid)) closePeer(uid);
        // The person with the smaller id starts each connection, so two never cross.
        for (const p of peers) {
          if (!pcs.current.has(p.uid) && currentUid < p.uid) await callPeer(p.uid).catch(() => {});
        }
        // Once everyone is connected, check for new connection messages less often.
        settled =
          Date.now() - lastMessageAt > 20_000 &&
          peers.every((p) => pcs.current.get(p.uid)?.connectionState === "connected");
      } catch {
        // try again on the next tick
      }
      if (!stopped) timer = setTimeout(tick, settled ? 10_000 : 2500);
    };
    let timer = setTimeout(tick, 300);
    // A Realtime ping addressed to this viewer means a call message is waiting: pick it up now.
    const unsubscribe = subscribeToParty(partyId, {
      onSignal: (to) => {
        if (stopped || to !== currentUid) return;
        clearTimeout(timer);
        timer = setTimeout(tick, 50);
      },
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs for the life of the call
  }, [inCall, currentUid]);

  async function join(withVideo: boolean) {
    setJoining(true);
    setNote("");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(
          "This browser cannot use the camera or microphone here. Open the site in Chrome or Safari over https.",
        );
      }
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: withVideo ? { width: 640, height: 360, frameRate: 24 } : false,
        });
      } catch (first) {
        // A busy or missing camera should not stop someone joining by voice.
        const name = (first as { name?: string }).name ?? "";
        if (!withVideo || !/NotFound|NotReadable|Overconstrained|AbortError/i.test(name))
          throw first;
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        withVideo = false;
      }
      localRef.current = stream;
      try {
        const ice = await postRef
          .current({ action: "ice_servers" })
          .catch((): Record<string, unknown> => ({}));
        ICE_SERVERS = Array.isArray(ice["iceServers"])
          ? (ice["iceServers"] as RTCIceServer[])
          : FREE_ICE_SERVERS;
        const result = await postRef.current({
          action: "call_state",
          inCall: true,
          micOn: !hostMutedMe,
          camOn: withVideo,
        });
        if (result["hostMuted"] === true)
          stream.getAudioTracks().forEach((t) => (t.enabled = false));
      } catch (err) {
        stream.getTracks().forEach((t) => t.stop());
        localRef.current = null;
        throw err;
      }
      setHasVideo(withVideo);
      setCamOn(withVideo);
      setMicOn(!hostMutedMe);
      setInCall(true);
      setTimeout(() => {
        if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      }, 50);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      const name = (err as { name?: string }).name ?? "";
      setNote(
        /NotAllowed|Permission|Security/i.test(name + " " + message)
          ? "Camera or microphone is blocked for this site. Tap the lock icon next to the address, allow Camera and Microphone, then try again."
          : /NotFound/i.test(name)
            ? "No camera or microphone was found on this device."
            : /NotReadable/i.test(name)
              ? "Another app is using your camera or microphone. Close it and try again."
              : message || "Could not join the call.",
      );
    } finally {
      setJoining(false);
    }
  }

  async function leave() {
    for (const uid of Array.from(pcs.current.keys())) {
      void postRef.current({ action: "signal", targetUid: uid, kind: "bye" }).catch(() => {});
      closePeer(uid);
    }
    localRef.current?.getTracks().forEach((t) => t.stop());
    localRef.current = null;
    setInCall(false);
    setFailed({});
    await postRef.current({ action: "call_state", inCall: false }).catch(() => {});
  }

  // Leaving the page leaves the call.
  useEffect(() => {
    const onHide = () => {
      if (localRef.current) void leave();
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      onHide();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per page
  }, [partyId]);

  function toggleMic() {
    if (hostMutedMe && !micOn) {
      setNote("The host muted you. Ask the host to unmute you.");
      return;
    }
    const next = !micOn;
    localRef.current?.getAudioTracks().forEach((t) => (t.enabled = next));
    setMicOn(next);
    void postRef.current({ action: "call_state", micOn: next }).catch(() => {});
  }

  function toggleCam() {
    const next = !camOn;
    localRef.current?.getVideoTracks().forEach((t) => (t.enabled = next));
    setCamOn(next);
    void postRef.current({ action: "call_state", camOn: next }).catch(() => {});
  }

  const othersInCall = participants.filter((p) => p.inCall && p.uid !== currentUid);

  const onMediaRef = useRef(onMedia);
  onMediaRef.current = onMedia;
  useEffect(() => {
    onMediaRef.current?.({
      inCall,
      local: inCall ? localRef.current : null,
      camOn: hasVideo && camOn,
      micOn,
      remote,
    });
  }, [inCall, hasVideo, camOn, micOn, remote]);

  return (
    <div className="border-t border-white/5 bg-slate-950/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        {!inCall ? (
          <>
            <button
              type="button"
              disabled={joining}
              onClick={() => void join(true)}
              className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-400 disabled:opacity-50"
            >
              <Video size={14} /> Join video call
            </button>
            <button
              type="button"
              disabled={joining}
              onClick={() => void join(false)}
              className="flex items-center gap-1.5 rounded-xl border border-white/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/5 disabled:opacity-50"
            >
              <Phone size={14} /> Voice only
            </button>
            {othersInCall.length > 0 ? (
              <span className="text-[11px] text-slate-400">{othersInCall.length} in the call</span>
            ) : (
              <span className="text-[11px] text-slate-500">Free calls, up to 6 people</span>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={toggleMic}
              className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${micOn ? "bg-white/10 text-white" : "bg-red-500/20 text-red-300"}`}
            >
              {micOn ? <Mic size={14} /> : <MicOff size={14} />} {micOn ? "Mute" : "Unmute"}
            </button>
            {hasVideo ? (
              <button
                type="button"
                onClick={toggleCam}
                className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${camOn ? "bg-white/10 text-white" : "bg-red-500/20 text-red-300"}`}
              >
                {camOn ? <Video size={14} /> : <VideoOff size={14} />}{" "}
                {camOn ? "Camera off" : "Camera on"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void leave()}
              className="flex items-center gap-1.5 rounded-xl bg-red-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-400"
            >
              <PhoneOff size={14} /> Leave call
            </button>
          </>
        )}
      </div>
      {note ? <p className="mt-2 text-[11px] text-amber-300">{note}</p> : null}

      {inCall ? (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="relative aspect-video overflow-hidden rounded-xl bg-slate-800">
            {hasVideo ? (
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                className={`h-full w-full object-cover ${camOn ? "" : "invisible"}`}
                style={{ transform: "scaleX(-1)" }}
              />
            ) : null}
            {!hasVideo || !camOn ? (
              <div className="absolute inset-0 flex items-center justify-center text-lg font-bold text-slate-300">
                You
              </div>
            ) : null}
            <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px]">
              You{micOn ? "" : " (muted)"}
            </span>
          </div>
          {othersInCall.map((p) => (
            <div key={p.uid} className="relative">
              {remote[p.uid] ? (
                <RemoteTile
                  stream={remote[p.uid]!}
                  name={p.name}
                  muted={mutedForMe[p.uid] === true}
                  camOn={p.camOn !== false}
                />
              ) : (
                <div className="flex aspect-video items-center justify-center rounded-xl bg-slate-800 px-2 text-center text-[11px] text-slate-400">
                  {failed[p.uid]
                    ? `Can't connect to ${p.name} on this network. Try Wi-Fi.`
                    : `Connecting to ${p.name}…`}
                </div>
              )}
              <div className="absolute right-1 top-1 flex gap-1">
                <button
                  type="button"
                  title={mutedForMe[p.uid] ? "Hear them again" : "Mute them for you only"}
                  onClick={() => setMutedForMe((prev) => ({ ...prev, [p.uid]: !prev[p.uid] }))}
                  className="rounded bg-black/60 p-1 text-white"
                >
                  {mutedForMe[p.uid] ? <VolumeX size={12} /> : <Volume2 size={12} />}
                </button>
                {isHost ? (
                  <button
                    type="button"
                    title={
                      p.hostMuted ? "Let them talk again" : "Mute their microphone for everyone"
                    }
                    onClick={() =>
                      void postRef
                        .current({ action: "call_mute", targetUid: p.uid, muted: !p.hostMuted })
                        .catch(() => {})
                    }
                    className={`rounded p-1 text-white ${p.hostMuted ? "bg-red-500/80" : "bg-black/60"}`}
                  >
                    {p.hostMuted ? <MicOff size={12} /> : <Mic size={12} />}
                  </button>
                ) : null}
              </div>
              {p.micOn === false ? (
                <span className="absolute bottom-1 right-1 rounded bg-black/60 p-0.5">
                  <MicOff size={10} className="text-red-300" />
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
