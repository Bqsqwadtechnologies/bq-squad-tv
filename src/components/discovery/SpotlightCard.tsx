import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Film, Play, Star, X } from "lucide-react";

export type SpotlightItem = {
  id: string;
  title: string;
  producerName?: string | null;
  averageStars?: number;
  ratingCount?: number;
  posterUrl: string | null;
  backdropUrl?: string | null;
  trailerUrl?: string | null;
  promoted?: boolean;
};

const ROTATE_MS = 8_000;
/** After the viewer touches the card, it waits this long before rotating again. */
const PAUSE_AFTER_INTERACTION_MS = 20_000;

/**
 * Large promoted card at the top of the home screen (PLAN.md §6a). Promoted titles come
 * first, then the highest-rated ones. It rotates every 8 seconds, stops while a trailer plays
 * or the viewer is using it, and works with arrow keys / a TV remote (left/right, OK to play).
 */
export function SpotlightCard({ items }: { items: SpotlightItem[] }) {
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [trailerFailed, setTrailerFailed] = useState(false);
  const pausedUntil = useRef(0);
  const count = items.length;
  const item = items[Math.min(index, count - 1)];

  useEffect(() => {
    if (index >= count) setIndex(0);
  }, [count, index]);

  useEffect(() => {
    if (count < 2 || playing) return;
    const timer = window.setInterval(() => {
      if (Date.now() < pausedUntil.current) return;
      if (document.visibilityState !== "visible") return;
      setIndex((current) => (current + 1) % count);
    }, ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [count, playing]);

  const touch = () => {
    pausedUntil.current = Date.now() + PAUSE_AFTER_INTERACTION_MS;
  };
  const go = useCallback(
    (delta: number) => {
      touch();
      setPlaying(false);
      setTrailerFailed(false);
      setIndex((current) => (current + delta + count) % count);
    },
    [count],
  );

  if (!item) return null;
  const image = item.backdropUrl || item.posterUrl;
  const canPlayTrailer = !!item.trailerUrl && !trailerFailed;
  const watchMovie = () =>
    void navigate({ to: "/content/$assetId", params: { assetId: item.id }, hash: "play" });
  const play = () => {
    touch();
    if (canPlayTrailer) setPlaying(true);
    else watchMovie();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "ArrowLeft" && count > 1) {
      event.preventDefault();
      go(-1);
    } else if (event.key === "ArrowRight" && count > 1) {
      event.preventDefault();
      go(1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      play();
    }
  };
  const stars =
    typeof item.averageStars === "number" && Number.isFinite(item.averageStars)
      ? Math.max(0, Math.min(5, item.averageStars))
      : 0;
  const ratings = Math.max(0, Math.floor(item.ratingCount ?? 0));

  return (
    <section
      className="keep-dark relative overflow-hidden rounded-3xl bg-slate-950 text-white shadow-lg outline-none focus-visible:ring-4 focus-visible:ring-sky-400"
      aria-roledescription="carousel"
      aria-label="Spotlight"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={touch}
      onMouseEnter={touch}
    >
      <div className="relative aspect-[16/9] w-full sm:aspect-[21/9]">
        {playing && item.trailerUrl ? (
          <>
            <video
              key={item.id}
              src={item.trailerUrl}
              poster={image ?? undefined}
              className="h-full w-full bg-black object-contain"
              autoPlay
              playsInline
              controls
              onEnded={() => setPlaying(false)}
              onError={() => {
                setTrailerFailed(true);
                setPlaying(false);
              }}
            />
            <button
              type="button"
              onClick={() => setPlaying(false)}
              className="absolute right-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-black/70 hover:bg-black/90"
              aria-label="Close trailer"
            >
              <X size={18} />
            </button>
            <span className="pointer-events-none absolute left-3 top-3 rounded-md bg-black/70 px-2 py-1 text-[11px] font-bold uppercase tracking-wide">
              Trailer · Free
            </span>
          </>
        ) : (
          <>
            {image ? (
              <img
                key={item.id}
                src={image}
                alt=""
                className="absolute inset-0 h-full w-full object-cover"
                loading="eager"
              />
            ) : (
              <div className="absolute inset-0 grid place-items-center bg-gradient-to-br from-sky-700 to-slate-900">
                <Film size={48} className="text-white/40" />
              </div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 p-5 sm:p-8">
              {item.promoted ? (
                <span className="rounded-md bg-sky-500 px-2 py-0.5 text-[10px] font-black uppercase tracking-wider">
                  Promoted
                </span>
              ) : (
                <span className="rounded-md bg-white/15 px-2 py-0.5 text-[10px] font-black uppercase tracking-wider">
                  Top rated
                </span>
              )}
              <h2 className="mt-2 line-clamp-2 text-2xl font-black tracking-tight sm:text-4xl">
                {item.title}
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-white/85">
                {item.producerName ? <span>{item.producerName}</span> : null}
                <span className="inline-flex items-center gap-1">
                  <Star size={14} className="fill-amber-400 text-amber-400" />
                  {ratings > 0
                    ? `${stars.toFixed(1)} (${ratings.toLocaleString()})`
                    : "No ratings yet"}
                </span>
              </div>
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={play}
                  className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-2.5 text-sm font-bold text-slate-900 shadow hover:bg-sky-50 active:scale-95"
                >
                  <Play size={16} fill="currentColor" />
                  {canPlayTrailer ? "Play trailer" : "Play"}
                </button>
                <Link
                  to="/content/$assetId"
                  params={{ assetId: item.id }}
                  hash="play"
                  className="inline-flex items-center gap-2 rounded-xl border border-white/40 bg-white/10 px-5 py-2.5 text-sm font-bold text-white backdrop-blur hover:bg-white/20"
                >
                  Watch movie
                </Link>
              </div>
            </div>
          </>
        )}
        {count > 1 && !playing ? (
          <>
            <button
              type="button"
              onClick={() => go(-1)}
              className="absolute left-2 top-1/2 hidden h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/50 hover:bg-black/80 sm:grid"
              aria-label="Previous"
            >
              <ChevronLeft size={20} />
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              className="absolute right-2 top-1/2 hidden h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/50 hover:bg-black/80 sm:grid"
              aria-label="Next"
            >
              <ChevronRight size={20} />
            </button>
          </>
        ) : null}
      </div>
      {count > 1 ? (
        <div className="absolute bottom-3 right-4 flex gap-1.5" aria-hidden={playing}>
          {items.map((entry, i) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => {
                touch();
                setPlaying(false);
                setTrailerFailed(false);
                setIndex(i);
              }}
              className={`h-1.5 rounded-full transition-all ${
                i === index ? "w-6 bg-white" : "w-1.5 bg-white/50"
              }`}
              aria-label={`Show ${entry.title}`}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
