import { useEffect, useRef, useState } from "react";
import { Play, RotateCcw, Volume2, VolumeX } from "lucide-react";

/**
 * The free trailer shown first when a viewer opens a title. It starts by itself (muted, as
 * browsers require), the viewer can turn the sound on, and "Watch now" starts the paid title.
 */
export function TrailerPlayer({
  src,
  poster,
  title,
  onWatchNow,
  watchLabel = "Watch now",
  watchDisabled = false,
  priceNote,
}: {
  src: string;
  poster?: string | null;
  title: string;
  onWatchNow: () => void;
  watchLabel?: string;
  watchDisabled?: boolean;
  priceNote?: string;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [muted, setMuted] = useState(true);
  const [ended, setEnded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setEnded(false);
    setFailed(false);
  }, [src]);

  if (failed) return null;

  const toggleSound = () => {
    const element = video.current;
    if (!element) return;
    element.muted = !element.muted;
    setMuted(element.muted);
    if (element.paused) void element.play().catch(() => undefined);
  };
  const replay = () => {
    const element = video.current;
    if (!element) return;
    element.currentTime = 0;
    setEnded(false);
    void element.play().catch(() => undefined);
  };

  return (
    <section
      className="relative mt-7 overflow-hidden rounded-3xl border border-white/10 bg-black text-white"
      aria-label={`Trailer for ${title}`}
    >
      <div className="relative aspect-video max-h-[70vh] w-full">
        <video
          ref={video}
          src={src}
          poster={poster ?? undefined}
          className="h-full w-full object-contain"
          autoPlay
          muted
          playsInline
          controls
          preload="metadata"
          onEnded={() => setEnded(true)}
          onPlay={() => setEnded(false)}
          onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
          onError={() => setFailed(true)}
        />
        <span className="pointer-events-none absolute left-3 top-3 rounded-md bg-black/70 px-2 py-1 text-[11px] font-bold uppercase tracking-wide">
          Trailer · Free
        </span>
        <button
          type="button"
          onClick={toggleSound}
          className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1.5 text-xs font-semibold hover:bg-black/90"
          aria-label={muted ? "Turn trailer sound on" : "Mute trailer"}
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          {muted ? "Sound off" : "Sound on"}
        </button>
        {ended && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 p-4 text-center">
            <p className="text-lg font-bold">Enjoyed the trailer?</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                disabled={watchDisabled}
                onClick={onWatchNow}
                className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-5 py-3 text-sm font-extrabold text-[#031039] disabled:opacity-50"
              >
                <Play size={16} fill="currentColor" /> {watchLabel}
              </button>
              <button
                type="button"
                onClick={replay}
                className="inline-flex items-center gap-2 rounded-xl border border-white/30 px-4 py-3 text-sm font-bold hover:bg-white/10"
              >
                <RotateCcw size={16} /> Replay trailer
              </button>
            </div>
            {priceNote && <p className="text-xs text-white/70">{priceNote}</p>}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-[#0b286f] to-[#07143d] px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold">{title}</p>
          <p className="text-xs text-blue-100/70">
            The trailer is free. {priceNote ?? "Tap Watch now for the full title."}
          </p>
        </div>
        <button
          type="button"
          disabled={watchDisabled}
          onClick={onWatchNow}
          className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-5 py-2.5 text-sm font-extrabold text-[#031039] disabled:opacity-50 hover:brightness-110"
        >
          <Play size={16} fill="currentColor" /> {watchLabel}
        </button>
      </div>
    </section>
  );
}
