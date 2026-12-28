import { useEffect, useMemo, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import {
  adsForPlace,
  isVideoAd,
  loadAds,
  reportAd,
  type AdPayload,
  type AdSlot,
} from "./ad-client";
import { AdCtaButton } from "./AdRotator";

/** A video that never reports its end still moves on after this long. */
const MAX_SECONDS = 75;
/** Only one video card plays with sound at a time. */
const SOUND_EVENT = "bq-video-ad-sound";

/**
 * A video ad shown like a movie card inside a row of titles, a little bigger than the title
 * cards around it so it stands out.
 *
 * - It starts playing by itself when it is on screen and stops by itself when scrolled away.
 * - It plays with sound when the browser allows; otherwise it plays muted and the speaker
 *   button turns the sound on. Only one card plays with sound at a time.
 * - When a video ends the card swaps straight to the next video ad for this place.
 * - Pages put many of these in their rows (beginning, middle, end). Pass `place`/`places` and
 *   each card plays its own share of the approved video ads.
 * - The whole video stays visible: it is fitted inside the card over a blurred copy of itself.
 */
export function VideoAdCard({
  slot,
  place,
  places,
  fill = false,
  className = "",
}: {
  slot: AdSlot;
  place: number;
  places: number;
  /** Fill a grid cell instead of the fixed movie-card width used in sliding rows. */
  fill?: boolean;
  className?: string;
}) {
  const [data, setData] = useState<AdPayload | null>(null);
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(false);
  const [muted, setMuted] = useState(false);
  const [broken, setBroken] = useState<Set<string>>(() => new Set());
  const box = useRef<HTMLAnchorElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const seen = useRef(new Set<string>());
  const id = useRef(`v${Math.random().toString(36).slice(2)}`);

  useEffect(() => {
    let alive = true;
    void loadAds(slot).then((value) => alive && setData(value));
    return () => {
      alive = false;
    };
  }, [slot]);

  const ads = useMemo(() => {
    const videos = (data?.ads ?? []).filter((ad) => isVideoAd(ad) && !broken.has(ad.id));
    return adsForPlace(videos, place, places);
  }, [data, broken, place, places]);
  const show = !!data?.setting?.enabled && ads.length > 0;
  const current = ads.length ? ads[index % ads.length] : undefined;

  const next = () => setIndex((value) => value + 1);

  // Plays by itself while on screen, stops when scrolled away.
  useEffect(() => {
    const element = box.current;
    if (!element || !show || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(!!entry && entry.intersectionRatio >= 0.6),
      { threshold: [0, 0.6, 1] },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [show]);

  // Another card took the sound: this one goes quiet.
  useEffect(() => {
    const onSound = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id.current) setMuted(true);
    };
    window.addEventListener(SOUND_EVENT, onSound);
    return () => window.removeEventListener(SOUND_EVENT, onSound);
  }, []);

  useEffect(() => {
    const element = video.current;
    if (!element || !current) return;
    if (!visible || (typeof document !== "undefined" && document.visibilityState !== "visible")) {
      element.pause();
      return;
    }
    element.muted = muted;
    void element
      .play()
      .then(() => {
        if (!muted) window.dispatchEvent(new CustomEvent(SOUND_EVENT, { detail: id.current }));
      })
      .catch(() => {
        // The browser blocks sound until the viewer taps the page: play muted instead.
        element.muted = true;
        setMuted(true);
        void element.play().catch(() => undefined);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, muted, current?.id]);

  // Safety net: move on even if a video never reports that it ended.
  useEffect(() => {
    if (!visible || !current || ads.length < 2) return;
    const seconds = Math.min(MAX_SECONDS, Math.max(5, (current.durationSeconds || 15) + 5));
    const timer = setTimeout(next, seconds * 1000);
    return () => clearTimeout(timer);
  }, [visible, current, ads.length]);

  // A view counts once per ad per page after one second on screen.
  useEffect(() => {
    if (!visible || !current || seen.current.has(current.id)) return;
    const timer = setTimeout(() => {
      seen.current.add(current.id);
      void reportAd(current, "impression");
    }, 1000);
    return () => clearTimeout(timer);
  }, [visible, current]);

  if (!show || !current) return null;

  return (
    <a
      ref={box}
      href={current.clickUrl ?? undefined}
      target={current.format === "promo" ? undefined : "_blank"}
      rel="noopener noreferrer sponsored"
      onClick={() => void reportAd(current, "click")}
      aria-label={`Advertisement: ${current.title}`}
      className={`group relative block shrink-0 snap-start overflow-hidden rounded-2xl border-2 border-cyan-300 bg-black shadow-lg ${fill ? "w-full" : "w-44 sm:w-56"} ${className}`}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden bg-black">
        {current.creativeUrl && (
          <img
            src={current.creativeUrl}
            alt=""
            aria-hidden
            className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-xl"
            referrerPolicy="no-referrer"
          />
        )}
        <video
          key={current.id}
          ref={video}
          src={current.videoUrl ?? undefined}
          poster={current.creativeUrl || undefined}
          className="relative h-full w-full object-contain"
          playsInline
          muted={muted}
          loop={ads.length < 2}
          preload="metadata"
          onEnded={() => {
            void reportAd(current, "complete");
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
        <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
          Ad
        </span>
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setMuted((value) => !value);
          }}
          className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
          aria-label={muted ? "Turn sound on" : "Mute"}
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
      </div>
      <div className="bg-white p-2.5">
        <h3 className="line-clamp-1 text-xs font-bold text-slate-900 sm:text-sm">
          {current.title}
        </h3>
        <AdCtaButton ad={current} className="mt-2" />
      </div>
    </a>
  );
}
