import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Pause, Play, Square, Trash2 } from "lucide-react";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";

const MAX_MS = 60_000;

function formatMs(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Plays a voice note from the watch party chat. Only people in the room can load it. */
export function VoiceNotePlayer({
  partyId,
  voiceId,
  durationMs,
  token,
  mine,
}: {
  partyId: string;
  voiceId: string;
  durationMs: number;
  token: string | null;
  mine: boolean;
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  const toggle = async () => {
    if (playing) {
      audio.current?.pause();
      return;
    }
    let src = url;
    if (!src) {
      setLoading(true);
      try {
        const response = await fetch(
          `/api/public/v1/watch-parties/${encodeURIComponent(partyId)}/voice/${encodeURIComponent(voiceId)}`,
          { headers: await getWebAuthHeaders(token) },
        );
        if (!response.ok) throw new Error();
        src = URL.createObjectURL(await response.blob());
        setUrl(src);
      } catch {
        setFailed(true);
        return;
      } finally {
        setLoading(false);
      }
    }
    const el = audio.current ?? new Audio();
    audio.current = el;
    if (el.src !== src) el.src = src;
    el.onplay = () => setPlaying(true);
    el.onpause = () => setPlaying(false);
    el.onended = () => {
      setPlaying(false);
      setProgress(0);
    };
    el.ontimeupdate = () =>
      setProgress(
        el.duration > 0 ? el.currentTime / el.duration : el.currentTime / (durationMs / 1000),
      );
    void el.play().catch(() => setFailed(true));
  };

  return (
    <div className="flex min-w-[180px] items-center gap-2">
      <button
        type="button"
        onClick={() => void toggle()}
        aria-label={playing ? "Pause voice note" : "Play voice note"}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${mine ? "bg-cyan-400 text-[#020817]" : "bg-white/15 text-white"}`}
      >
        {loading ? (
          <Loader2 size={14} className="animate-spin" />
        ) : playing ? (
          <Pause size={14} />
        ) : (
          <Play size={14} />
        )}
      </button>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
        <div
          className="h-full rounded-full bg-cyan-400"
          style={{ width: `${Math.min(100, progress * 100)}%` }}
        />
      </div>
      <span className="text-[10px] tabular-nums text-slate-400">
        {failed ? "Unavailable" : formatMs(durationMs)}
      </span>
    </div>
  );
}

function pickMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const type of [
    "audio/webm;codecs=opus",
    "audio/ogg;codecs=opus",
    "audio/mp4",
    "audio/webm",
  ]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return null;
}

/** Records a voice note (up to 60 seconds) and sends it to the room. */
export function VoiceNoteRecorder({
  disabled,
  onSend,
}: {
  disabled?: boolean;
  onSend: (note: { audio: string; mimeType: string; durationMs: number }) => Promise<void>;
}) {
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const cancelled = useRef(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      const ms = Date.now() - startedAt.current;
      setElapsed(ms);
      if (ms >= MAX_MS) recorder.current?.stop();
    }, 200);
    return () => clearInterval(timer);
  }, [recording]);

  const start = async () => {
    setError(null);
    const mime = pickMime();
    if (!mime || !navigator.mediaDevices?.getUserMedia) {
      setError("Voice notes are not supported in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 32_000 });
      chunks.current = [];
      cancelled.current = false;
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const durationMs = Math.min(MAX_MS, Date.now() - startedAt.current);
        if (cancelled.current || durationMs < 700) return;
        const blob = new Blob(chunks.current, { type: mime });
        const buffer = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let i = 0; i < buffer.length; i += 0x8000) {
          binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
        }
        setSending(true);
        try {
          await onSend({ audio: btoa(binary), mimeType: mime.split(";")[0]!, durationMs });
        } catch (e) {
          setError((e as Error).message || "Could not send the voice note.");
        } finally {
          setSending(false);
        }
      };
      recorder.current = rec;
      startedAt.current = Date.now();
      setElapsed(0);
      rec.start();
      setRecording(true);
    } catch {
      setError("Allow microphone access to record a voice note.");
    }
  };

  if (recording) {
    return (
      <div className="flex flex-1 items-center gap-2 rounded-xl border border-red-400/40 bg-red-500/10 px-3 py-1.5">
        <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
        <span className="flex-1 text-xs tabular-nums text-red-100">
          Recording {formatMs(elapsed)} / 1:00
        </span>
        <button
          type="button"
          aria-label="Cancel voice note"
          onClick={() => {
            cancelled.current = true;
            recorder.current?.stop();
          }}
          className="rounded-lg p-1.5 text-slate-300 hover:text-white"
        >
          <Trash2 size={15} />
        </button>
        <button
          type="button"
          aria-label="Send voice note"
          onClick={() => recorder.current?.stop()}
          className="rounded-lg bg-red-500 p-1.5 text-white"
        >
          <Square size={13} />
        </button>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        disabled={disabled || sending}
        onClick={() => void start()}
        aria-label="Record a voice note"
        title={error ?? "Record a voice note"}
        className="rounded-xl border border-white/10 bg-white/5 p-2 text-cyan-300 transition hover:bg-white/10 disabled:opacity-40"
      >
        {sending ? <Loader2 size={15} className="animate-spin" /> : <Mic size={15} />}
      </button>
      {error && (
        <span className="sr-only" role="status">
          {error}
        </span>
      )}
    </>
  );
}
