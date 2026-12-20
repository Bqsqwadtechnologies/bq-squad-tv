import { useEffect, useMemo, useRef, useState } from "react";
import { loadAds, reportAd, type AdSetting, type ServedAd } from "./ad-client";

export type RotatorAd = ServedAd;
export type RotatorSetting = AdSetting;

type Slot = "home_banner" | "web_banner";

const HEIGHTS: Record<RotatorSetting["size"], string> = {
  compact: "h-20 sm:h-24",
  standard: "h-28 sm:h-36",
  large: "h-40 sm:h-56",
};

/**
 * Self-changing banner for BQ SQWAD Ads, shown to everyone (signed in or not).
 * Image banners and muted video ads rotate by themselves. It appears only where the
 * Zillionaire placed the slot (`anchor`). A view counts once per ad per page after
 * at least half of it has been on screen for one second.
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
  const seen = useRef(new Set<string>());
  const box = useRef<HTMLDivElement | null>(null);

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
  const current = ads[index % Math.max(1, ads.length)];
  const isVideo = current?.format === "video" && !!current.videoUrl;

  useEffect(() => {
    if (!show || ads.length < 2 || paused) return;
    const seconds = isVideo
      ? Math.max(setting?.rotateSeconds ?? 7, current?.durationSeconds ?? 15)
      : Math.max(3, setting?.rotateSeconds ?? 7);
    const timer = setTimeout(() => setIndex((value) => (value + 1) % ads.length), seconds * 1000);
    return () => clearTimeout(timer);
  }, [show, ads.length, paused, setting?.rotateSeconds, index, isVideo, current?.durationSeconds]);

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

  return (
    <div
      ref={box}
      className={`relative mx-auto w-full max-w-6xl overflow-hidden rounded-2xl border border-border bg-card ${className}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      aria-roledescription="carousel"
      aria-label="Sponsored"
    >
      <a
        href={current.clickUrl ?? undefined}
        target={current.format === "promo" ? undefined : "_blank"}
        rel="noopener noreferrer sponsored"
        onClick={(event) => {
          if (preview) {
            event.preventDefault();
            return;
          }
          void reportAd(current, "click");
        }}
        className={`block w-full ${HEIGHTS[setting.size]}`}
      >
        {isVideo ? (
          <video
            key={current.id}
            src={current.videoUrl ?? undefined}
            poster={current.creativeUrl}
            className="h-full w-full object-cover"
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
          />
        ) : (
          <img
            key={current.id}
            src={current.creativeUrl}
            alt={current.title}
            className="h-full w-full object-cover animate-in fade-in duration-500"
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        )}
      </a>
      {setting.showSponsoredLabel && (
        <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
          {current.format === "promo" ? "Promoted" : "Sponsored"}
          {current.advertiserName ? ` · ${current.advertiserName}` : ""}
        </span>
      )}
      <a
        href="/advertise"
        className="absolute right-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-black/80"
      >
        Advertise with us
      </a>
      {ads.length > 1 && (
        <div className="absolute bottom-2 left-0 right-0 flex justify-center gap-1.5">
          {ads.map((ad, i) => (
            <button
              key={ad.id}
              type="button"
              aria-label={`Show ad ${i + 1} of ${ads.length}`}
              onClick={() => setIndex(i)}
              className={`h-1.5 rounded-full transition-all ${i === index % ads.length ? "w-5 bg-white" : "w-1.5 bg-white/50"}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
