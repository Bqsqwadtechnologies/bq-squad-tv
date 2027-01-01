import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Pause,
  Play,
  ShoppingBag,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  adLink,
  adsForPlace,
  isVideoAd,
  loadAds,
  reportAd,
  type AdSetting,
  type ServedAd,
} from "./ad-client";

export type RotatorAd = ServedAd;
export type RotatorSetting = AdSetting;

type Slot = "home_banner" | "web_banner";

/** The button on an ad, as picked by whoever uploaded it. */
export function AdCtaButton({ ad, className = "" }: { ad: RotatorAd; className?: string }) {
  const label = ad.ctaLabel || (ad.format === "promo" ? "Watch now" : "Visit");
  const Icon = /buy|shop|order/i.test(label)
    ? ShoppingBag
    : /watch|play|view|listen/i.test(label)
      ? Play
      : ExternalLink;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-cyan-300 px-3 py-1.5 text-xs font-extrabold text-[#031039] shadow sm:px-4 sm:py-2 sm:text-sm ${className}`}
    >
      <Icon size={14} fill={Icon === Play ? "currentColor" : "none"} /> {label}
    </span>
  );
}

/**
 * Wide in-page banner slider. Shows banner ads and banner promotions only — video ads play in
 * movie cards (see VideoAdCard).
 *
 * - Kept small: the frame has a fixed, modest height on phones and computers, and the picture is
 *   stretched to fill the whole banner from edge to edge.
 * - Video ads play in banner places too, at the same size, with sound, a mute button and a pause
 *   button: every other banner place plays a video, and places with no pictures always do.
 * - Pages place many of these between their rows. Pass `place`/`places` and each one shows its
 *   own share of the approved banners, so different banners appear above and below each row.
 * - Banners change by themselves quickly; viewers can swipe or use the arrows.
 * - A view counts once per ad per page after half of it has been on screen for one second.
 *   When an ad reaches the views it paid for, the server stops sending it.
 */
export function AdRotator({
  slot,
  anchor,
  place,
  places = 1,
  preview,
  className = "",
}: {
  slot: Slot;
  /** Older single-place layouts (admin preview): show only where the admin put the slider. */
  anchor?: RotatorSetting["anchor"];
  /** Which of the page's banner places this is (0-based). */
  place?: number;
  /** How many banner places the page has. */
  places?: number;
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
  const [drag, setDrag] = useState(0);
  const seen = useRef(new Set<string>());
  const box = useRef<HTMLDivElement | null>(null);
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

  const setting = data?.setting;
  const ads = useMemo(() => {
    const banners = (data?.ads ?? []).filter((ad) => !isVideoAd(ad) && !!ad.creativeUrl);
    const share = place === undefined ? banners : adsForPlace(banners, place, places);
    return share.slice(0, Math.max(1, setting?.maxAdsInRotation ?? share.length));
  }, [data, place, places, setting?.maxAdsInRotation]);
  const placed = place !== undefined || !anchor || setting?.anchor === anchor;
  const show = !!setting && setting.enabled && placed && ads.length > 0;
  const position = ads.length ? index % ads.length : 0;
  const current = ads[position];

  const go = useCallback(
    (step: number) => {
      if (ads.length < 2) return;
      setIndex((value) => (value + step + ads.length) % ads.length);
    },
    [ads.length],
  );

  useEffect(() => {
    if (!show || ads.length < 2 || paused) return;
    const seconds = Math.max(3, setting?.rotateSeconds ?? 6);
    const timer = setTimeout(() => go(1), seconds * 1000);
    return () => clearTimeout(timer);
  }, [show, ads.length, paused, setting?.rotateSeconds, index, go]);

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

  const videos = useMemo(() => {
    const list = (data?.ads ?? []).filter((ad) => isVideoAd(ad));
    return place === undefined ? list : adsForPlace(list, place, places);
  }, [data, place, places]);

  // Video ads take turns with banner pictures: the 1st, 3rd, 5th… banner place on a page plays
  // a video ad whenever there is one, the others show pictures. A place with no pictures always
  // plays videos, so approved video ads are never hidden behind picture banners.
  const videoTurn = ads.length === 0 || (place ?? 0) % 2 === 0;
  if (!!setting && setting.enabled && placed && videos.length > 0 && videoTurn) {
    return (
      <BannerVideo
        videos={videos}
        preview={!!preview}
        showSponsoredLabel={setting.showSponsoredLabel}
        className={className}
      />
    );
  }

  if (!show || !current || !setting) return null;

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
    if (preview || Math.abs(drag) > 8) {
      event.preventDefault();
      return;
    }
    void reportAd(ad, "click");
  };

  return (
    <div
      ref={box}
      className={`relative w-full select-none overflow-hidden rounded-2xl border border-border bg-black shadow-md ${className}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      style={{ touchAction: "pan-y" }}
      aria-roledescription="carousel"
      aria-label="Advertisement"
    >
      {/* All slides share one spot of a fixed, modest height; each picture is stretched to fill
          the whole banner. */}
      <div className="grid h-36 sm:h-48 md:h-56">
        {ads.map((ad, i) => {
          const isCurrent = i === position;
          const link = adLink(ad);
          return (
            <a
              key={ad.id}
              href={link.href}
              target={link.target}
              rel="noopener noreferrer sponsored"
              onClick={(event) => open(ad, event)}
              draggable={false}
              aria-hidden={!isCurrent}
              tabIndex={isCurrent ? 0 : -1}
              className={`relative col-start-1 row-start-1 flex h-full items-center justify-center overflow-hidden transition-opacity duration-500 ${isCurrent ? "z-[1] opacity-100" : "pointer-events-none opacity-0"}`}
            >
              <img
                src={ad.creativeUrl}
                alt={ad.title}
                className="relative block h-full w-full object-cover"
                loading={isCurrent || i === (position + 1) % ads.length ? "eager" : "lazy"}
                referrerPolicy="no-referrer"
                draggable={false}
              />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/75 via-black/25 to-transparent px-3 pb-5 pt-8 sm:px-5 sm:pb-6">
                <p className="min-w-0 truncate text-sm font-bold text-white drop-shadow sm:text-lg">
                  {ad.title}
                </p>
                <AdCtaButton ad={ad} className="pointer-events-auto" />
              </div>
            </a>
          );
        })}
      </div>

      {setting.showSponsoredLabel && (
        <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
          Ad
        </span>
      )}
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

/** Only one banner video plays with sound at a time. */
const BANNER_SOUND_EVENT = "bq-banner-video-sound";

/**
 * A video ad playing inside a banner place. The frame is the full width of the page and shaped
 * 16:9 like the video, so the whole picture fits with nobody cut off at the top or bottom. Plays with sound when the browser allows (otherwise muted until the
 * viewer taps the speaker), has mute and pause buttons, stops when scrolled away and moves on to
 * the next video when one ends.
 */
function BannerVideo({
  videos,
  preview,
  showSponsoredLabel,
  className,
}: {
  videos: RotatorAd[];
  preview: boolean;
  showSponsoredLabel: boolean;
  className: string;
}) {
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(false);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [broken, setBroken] = useState<Set<string>>(() => new Set());
  const box = useRef<HTMLDivElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const seen = useRef(new Set<string>());
  const id = useRef(`b${Math.random().toString(36).slice(2)}`);
  const list = videos.filter((ad) => !broken.has(ad.id));
  const current = list.length ? list[index % list.length] : undefined;
  const next = () => setIndex((value) => value + 1);

  useEffect(() => {
    const element = box.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(!!entry && entry.intersectionRatio >= 0.5),
      { threshold: [0, 0.5, 1] },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [current?.id]);

  useEffect(() => {
    const onSound = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id.current) setMuted(true);
    };
    window.addEventListener(BANNER_SOUND_EVENT, onSound);
    return () => window.removeEventListener(BANNER_SOUND_EVENT, onSound);
  }, []);

  useEffect(() => {
    const element = video.current;
    if (!element || !current) return;
    const hidden = typeof document !== "undefined" && document.visibilityState !== "visible";
    if (!visible || paused || hidden) {
      element.pause();
      return;
    }
    element.muted = muted;
    void element
      .play()
      .then(() => {
        if (!muted) {
          window.dispatchEvent(new CustomEvent(BANNER_SOUND_EVENT, { detail: id.current }));
        }
      })
      .catch(() => {
        // The browser blocks sound until the viewer taps the page: play muted instead.
        element.muted = true;
        setMuted(true);
        void element.play().catch(() => undefined);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, muted, paused, current?.id]);

  useEffect(() => {
    if (preview || !visible || !current || seen.current.has(current.id)) return;
    const timer = setTimeout(() => {
      seen.current.add(current.id);
      void reportAd(current, "impression");
    }, 1000);
    return () => clearTimeout(timer);
  }, [visible, current, preview]);

  if (!current) return null;
  const link = adLink(current);
  const stop = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={box}
      className={`relative aspect-video max-h-[80vh] w-full overflow-hidden rounded-2xl border border-border bg-black shadow-md ${className}`}
      aria-label="Advertisement"
    >
      <a
        href={link.href}
        target={link.target}
        rel="noopener noreferrer sponsored"
        onClick={(event) => (preview ? event.preventDefault() : void reportAd(current, "click"))}
        className="absolute inset-0 block"
      >
        {/* The frame is 16:9 like the video itself, so the whole video fills the banner with
            nothing cut off at the top or bottom. On very tall videos or capped screens the video
            is shown whole, with a soft blurred copy of its poster filling the sides. */}
        {current.creativeUrl ? (
          <img
            src={current.creativeUrl}
            alt=""
            aria-hidden
            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-2xl"
            referrerPolicy="no-referrer"
          />
        ) : null}
        <video
          key={current.id}
          ref={video}
          src={current.videoUrl ?? undefined}
          poster={current.creativeUrl || undefined}
          className="relative h-full w-full object-contain"
          playsInline
          muted={muted}
          loop={list.length < 2}
          preload="metadata"
          onEnded={() => {
            if (!preview) void reportAd(current, "complete");
            next();
          }}
          onError={() =>
            setBroken((value) => {
              const copy = new Set(value);
              copy.add(current.id);
              return copy;
            })
          }
        />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/75 via-black/25 to-transparent px-3 pb-3 pt-8 sm:px-5 sm:pb-4">
          <p className="min-w-0 truncate text-sm font-bold text-white drop-shadow sm:text-lg">
            {current.title}
          </p>
          <AdCtaButton ad={current} className="pointer-events-auto" />
        </div>
      </a>
      {showSponsoredLabel && (
        <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
          Ad
        </span>
      )}
      <div className="absolute right-2 top-2 flex gap-2">
        <button
          type="button"
          onClick={(event) => {
            stop(event);
            setPaused((value) => !value);
          }}
          className="grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
          aria-label={paused ? "Play" : "Pause"}
        >
          {paused ? <Play size={16} fill="currentColor" /> : <Pause size={16} />}
        </button>
        <button
          type="button"
          onClick={(event) => {
            stop(event);
            setMuted((value) => !value);
          }}
          className="grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
          aria-label={muted ? "Turn sound on" : "Mute"}
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
      </div>
    </div>
  );
}
