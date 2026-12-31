import { useEffect, useMemo, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import {
  adLink,
  adsForPlace,
  isVideoAd,
  loadAds,
  reportAd,
  type AdPayload,
  type AdSlot,
} from "./ad-client";
import { AdCtaButton } from "./AdRotator";
import { AdSocialBar } from "./AdSocial";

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
 * - Same width and height as the movie cards around it; the video fills the whole picture area
 *   edge to edge (cropped like a poster, never squeezed or stretched).
 * - Viewers can like, dislike and comment under every ad.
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
  const box = useRef<HTMLDivElement | null>(null);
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

  // The card loads after the row of titles. Browsers keep a snapping row on the card it was
  // showing, so a card added at the start ended up scrolled out of sight. Bring the row back to
  // the start once, unless the viewer has already scrolled it themselves.
  useEffect(() => {
    const element = box.current;
    const row = element?.parentElement;
    if (!element || !row || !show) return;
    if (row.scrollWidth <= row.clientWidth) return;
    const cardStart = element.offsetLeft - row.offsetLeft;
    if (cardStart < row.scrollLeft && row.scrollLeft <= element.offsetWidth + 48) {
      row.scrollTo({ left: Math.max(0, cardStart - 8), behavior: "auto" });
    }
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

  const link = adLink(current);
  return (
    <div
      ref={box}
      aria-label={`Advertisement: ${current.title}`}
      className={`group relative block shrink-0 snap-start overflow-hidden rounded-2xl border-2 border-cyan-300 bg-white shadow-sm ${fill ? "w-full" : "w-36 sm:w-44"} ${className}`}
    >
      <a
        href={link.href}
        target={link.target}
        rel="noopener noreferrer sponsored"
        onClick={() => void reportAd(current, "click")}
        className="relative block aspect-[2/3] w-full overflow-hidden bg-black"
      >
        <video
          key={current.id}
          ref={video}
          src={current.videoUrl ?? undefined}
          poster={current.creativeUrl || undefined}
          className="absolute inset-0 h-full w-full object-cover"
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
        {ads.length > 1 ? (
          <span className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center gap-1">
            {ads.map((ad, i) => (
              <span
                key={ad.id}
                className={`h-1.5 rounded-full transition-all ${i === index % ads.length ? "w-4 bg-white" : "w-1.5 bg-white/50"}`}
              />
            ))}
          </span>
        ) : null}
      </a>
      <div className="p-2.5">
        <a
          href={link.href}
          target={link.target}
          rel="noopener noreferrer sponsored"
          onClick={() => void reportAd(current, "click")}
          className="block"
        >
          <h3 className="line-clamp-1 text-xs font-bold text-slate-900 sm:text-sm">
            {current.title}
          </h3>
          {current.advertiserName ? (
            <p className="line-clamp-1 text-[11px] text-slate-600">{current.advertiserName}</p>
          ) : null}
          <AdCtaButton ad={current} className="mt-2" />
        </a>
        <AdSocialBar adId={current.id} adTitle={current.title} />
      </div>
    </div>
  );
}
