import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Play, Volume2, VolumeX } from "lucide-react";
import { loadAds, reportAd, type AdSetting, type ServedAd } from "./ad-client";

export type RotatorAd = ServedAd;
export type RotatorSetting = AdSetting;

type Slot = "home_banner" | "web_banner";

const HEIGHTS: Record<RotatorSetting["size"], string> = {
  compact: "h-24 sm:h-28",
  standard: "h-36 sm:h-44",
  large: "h-48 sm:h-64",
};
/** Video ads and trailers need more room so the picture can actually be seen. */
const VIDEO_HEIGHTS: Record<RotatorSetting["size"], string> = {
  compact: "h-44 sm:h-56",
  standard: "h-52 sm:h-72",
  large: "h-60 sm:h-96",
};
/** Longest a single video stays before the next slide, even if it never reports its end. */
const MAX_VIDEO_SECONDS = 330;

const playsVideo = (ad: RotatorAd | undefined) =>
  !!ad?.videoUrl && (ad.format === "video" || (ad.format === "promo" && ad.promoStyle === "video"));

/**
 * In-page slider for BQ SQWAD Ads and producer promotions, shown to everyone.
 *
 * - Banners, video ads and promoted titles slide between each other by themselves, and viewers
 *   can swipe or use the arrows. Nothing pops up over the page.
 * - Video ads and video promotions (the title's free trailer) start muted; viewers can turn the
 *   sound on. A video moves to the next slide when it ends; a lone video keeps playing.
 * - Every picture is fitted to the slot: the whole poster or banner stays visible over a soft,
 *   blurred copy of itself, so nothing important is cut off whatever size was uploaded.
 * - A view counts once per ad per page after half of it has been on screen for one second.
 */
export function AdRotator({
  slot,
  anchor,
  preview,
  className = "",
}: {
  slot: Slot;
  anchor: RotatorSetting["anchor"];
  /** Admin preview: render with these values, never count. */
  preview?: { setting: RotatorSetting; ads: RotatorAd[] };
  className?: string;
}) {
  const [data, setData] = useState<{ setting: RotatorSetting; ads: RotatorAd[] } | null>(
    preview ?? null,
  );
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(true);
  const [brokenVideos, setBrokenVideos] = useState<Set<string>>(() => new Set());
  const [drag, setDrag] = useState(0);
  const seen = useRef(new Set<string>());
  const box = useRef<HTMLDivElement | null>(null);
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const touch = useRef<{ x: number; y: number; id: number } | null>(null);

  useEffect(() => {
    if (preview) {
      setData(preview);
      return;
    }
    let alive = true;
    void loadAds(slot).then((value) => alive && setData(value));
    return () => {
      alive = false;
    };
  }, [slot, preview]);

  const ads = useMemo(() => data?.ads ?? [], [data]);
  const setting = data?.setting;
  const show = !!setting && setting.enabled && setting.anchor === anchor && ads.length > 0;
  const position = ads.length ? index % ads.length : 0;
  const current = ads[position];
  const currentIsVideo = playsVideo(current) && !brokenVideos.has(current!.id);
  const anyVideo = ads.some((ad) => playsVideo(ad) && !brokenVideos.has(ad.id));

  const go = useCallback(
    (step: number) => {
      if (ads.length < 2) return;
      setIndex((value) => (value + step + ads.length) % ads.length);
    },
    [ads.length],
  );

  // Pictures change after the set number of seconds; videos change when they end.
  useEffect(() => {
    if (!show || ads.length < 2 || paused) return;
    const seconds = currentIsVideo ? MAX_VIDEO_SECONDS : Math.max(3, setting?.rotateSeconds ?? 7);
    const timer = setTimeout(() => go(1), seconds * 1000);
    return () => clearTimeout(timer);
  }, [show, ads.length, paused, setting?.rotateSeconds, index, currentIsVideo, go]);

  // Only the slide on screen plays; the others wait at the start.
  useEffect(() => {
    videos.current.forEach((element, id) => {
      if (id === current?.id && visible) {
        element.muted = muted;
        void element.play().catch(() => {
          // Browsers may block sound until the viewer taps; fall back to muted playback.
          element.muted = true;
          setMuted(true);
          void element.play().catch(() => undefined);
        });
      } else {
        element.pause();
        if (id !== current?.id) element.currentTime = 0;
      }
    });
  }, [current?.id, visible, muted]);

  useEffect(() => {
    const element = box.current;
    if (!element || !show || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(!!entry && entry.intersectionRatio >= 0.5),
      { threshold: [0, 0.5, 1] },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [show]);

  useEffect(() => {
    if (preview || !visible || !current || seen.current.has(current.id)) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    const timer = setTimeout(() => {
      seen.current.add(current.id);
      void reportAd(current, "impression");
    }, 1200);
    return () => clearTimeout(timer);
  }, [visible, current, preview]);

  if (!show || !current || !setting) return null;

  const height = anyVideo ? VIDEO_HEIGHTS[setting.size] : HEIGHTS[setting.size];

  const onPointerDown = (event: React.PointerEvent) => {
    if (ads.length < 2 || event.pointerType === "mouse") return;
    touch.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
    setPaused(true);
  };
  const onPointerMove = (event: React.PointerEvent) => {
    const start = touch.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    if (Math.abs(dx) > Math.abs(event.clientY - start.y)) setDrag(dx);
  };
  const onPointerEnd = () => {
    if (!touch.current) return;
    const width = box.current?.clientWidth ?? 300;
    if (Math.abs(drag) > Math.min(80, width * 0.18)) go(drag < 0 ? 1 : -1);
    touch.current = null;
    setDrag(0);
    setPaused(false);
  };

  const open = (ad: RotatorAd, event: React.MouseEvent) => {
    if (preview) {
      event.preventDefault();
      return;
    }
    if (Math.abs(drag) > 8) {
      event.preventDefault();
      return;
    }
    void reportAd(ad, "click");
  };

  return (
    <div
      ref={box}
      className={`relative mx-auto w-full max-w-6xl select-none overflow-hidden rounded-2xl border border-border bg-black ${height} ${className}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      style={{ touchAction: "pan-y" }}
      aria-roledescription="carousel"
      aria-label={current.format === "promo" ? "Promoted" : "Sponsored"}
    >
      <div
        className={`flex h-full ${drag ? "" : "transition-transform duration-500 ease-out"}`}
        style={{ transform: `translateX(calc(${-position * 100}% + ${drag}px))` }}
      >
        {ads.map((ad, i) => {
          const isCurrent = i === position;
          const video = playsVideo(ad) && !brokenVideos.has(ad.id);
          const isPromo = ad.format === "promo";
          return (
            <a
              key={ad.id}
              href={ad.clickUrl ?? undefined}
              target={isPromo ? undefined : "_blank"}
              rel="noopener noreferrer sponsored"
              onClick={(event) => open(ad, event)}
              draggable={false}
              aria-hidden={!isCurrent}
              tabIndex={isCurrent ? 0 : -1}
              className="relative block h-full w-full shrink-0 overflow-hidden"
            >
              {/* Soft backdrop so any size of poster or banner fills the slot. */}
              {ad.creativeUrl && (
                <img
                  src={ad.creativeUrl}
                  alt=""
                  aria-hidden
                  className="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-2xl"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  draggable={false}
                />
              )}
              {video ? (
                <video
                  ref={(element) => {
                    if (element) videos.current.set(ad.id, element);
                    else videos.current.delete(ad.id);
                  }}
                  src={
                    isCurrent || Math.abs(i - position) <= 1
                      ? (ad.videoUrl ?? undefined)
                      : undefined
                  }
                  poster={ad.creativeUrl || undefined}
                  className="relative h-full w-full object-contain"
                  muted
                  playsInline
                  loop={ads.length < 2}
                  preload={isCurrent ? "auto" : "metadata"}
                  onEnded={() => isCurrent && go(1)}
                  onError={() =>
                    setBrokenVideos((value) => {
                      const next = new Set(value);
                      next.add(ad.id);
                      return next;
                    })
                  }
                />
              ) : (
                <img
                  src={ad.creativeUrl}
                  alt={ad.title}
                  className="relative h-full w-full object-contain"
                  loading={isCurrent ? "eager" : "lazy"}
                  referrerPolicy="no-referrer"
                  draggable={false}
                />
              )}
              {isPromo && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3 pb-6 pt-10 sm:px-5">
                  <p className="min-w-0 truncate text-sm font-bold text-white sm:text-lg">
                    {ad.title}
                  </p>
                  <span className="pointer-events-auto inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-cyan-300 px-3 py-1.5 text-xs font-extrabold text-[#031039] sm:text-sm">
                    <Play size={14} fill="currentColor" /> {video ? "Watch now" : "Watch trailer"}
                  </span>
                </div>
              )}
            </a>
          );
        })}
      </div>

      {setting.showSponsoredLabel && (
        <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
          {current.format === "promo" ? "Promoted" : "Sponsored"}
          {current.advertiserName ? ` · ${current.advertiserName}` : ""}
        </span>
      )}
      <div className="absolute right-2 top-2 flex items-center gap-1.5">
        {currentIsVideo && (
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
              setMuted((value) => !value);
            }}
            className="inline-flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-[10px] font-semibold text-white hover:bg-black/80"
            aria-label={muted ? "Turn sound on" : "Mute"}
          >
            {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            <span className="hidden sm:inline">{muted ? "Sound off" : "Sound on"}</span>
          </button>
        )}
        <a
          href="/advertise"
          className="rounded-md bg-black/60 px-2 py-1 text-[10px] font-semibold text-white hover:bg-black/80"
        >
          Advertise with us
        </a>
      </div>
      {ads.length > 1 && (
        <>
          <button
            type="button"
            onClick={() => go(-1)}
            aria-label="Previous"
            className="absolute left-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-black/50 p-1.5 text-white hover:bg-black/80 sm:block"
          >
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            onClick={() => go(1)}
            aria-label="Next"
            className="absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-black/50 p-1.5 text-white hover:bg-black/80 sm:block"
          >
            <ChevronRight size={18} />
          </button>
          <div className="absolute bottom-2 left-0 right-0 flex justify-center gap-1.5">
            {ads.map((ad, i) => (
              <button
                key={ad.id}
                type="button"
                aria-label={`Show ${i + 1} of ${ads.length}`}
                onClick={() => setIndex(i)}
                className={`h-1.5 rounded-full transition-all ${i === position ? "w-5 bg-white" : "w-1.5 bg-white/50"}`}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
