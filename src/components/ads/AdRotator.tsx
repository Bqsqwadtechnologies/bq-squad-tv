import { useEffect, useMemo, useRef, useState } from "react";
import { getActiveWebIdToken, getWebAuthHeaders } from "@/lib/firebase-web-auth";

export type RotatorAd = {
  id: string;
  title: string;
  advertiserName: string;
  creativeUrl: string;
  clickUrl: string | null;
};

export type RotatorSetting = {
  enabled: boolean;
  anchor: "top" | "middle" | "bottom";
  size: "compact" | "standard" | "large";
  rotateSeconds: number;
  showSponsoredLabel: boolean;
  maxAdsInRotation: number;
};

type Slot = "home_banner" | "web_banner";

const cache = new Map<Slot, Promise<{ setting: RotatorSetting; ads: RotatorAd[] } | null>>();

function loadRotation(slot: Slot) {
  const existing = cache.get(slot);
  if (existing) return existing;
  const pending = (async () => {
    const token = await getActiveWebIdToken();
    if (!token) return null;
    const response = await fetch(`/api/public/v1/ads/rotation?slot=${slot}`, {
      headers: await getWebAuthHeaders(token),
      cache: "no-store",
    });
    if (!response.ok) return null;
    return (await response.json()) as { setting: RotatorSetting; ads: RotatorAd[] };
  })().catch(() => null);
  cache.set(slot, pending);
  // Fresh rotation on the next page visit.
  setTimeout(() => cache.delete(slot), 60_000);
  return pending;
}

async function track(adId: string, event: "impression" | "click", slot: Slot) {
  try {
    const token = await getActiveWebIdToken();
    if (!token) return;
    await fetch(`/api/public/v1/ads/${encodeURIComponent(adId)}/events`, {
      method: "POST",
      headers: { ...(await getWebAuthHeaders(token)), "Content-Type": "application/json" },
      body: JSON.stringify({ event, platform: "web", slot, positionSeconds: 0 }),
      keepalive: true,
    });
  } catch {
    // Tracking never interrupts viewing.
  }
}

const HEIGHTS: Record<RotatorSetting["size"], string> = {
  compact: "h-20 sm:h-24",
  standard: "h-28 sm:h-36",
  large: "h-40 sm:h-56",
};

/**
 * Self-changing banner for BQ SQWAD Ads. It shows only when the admin placed the
 * slot at this `anchor`. A view is counted once per ad per page while at least
 * half of the banner is on screen.
 */
export function AdRotator({
  slot,
  anchor,
  preview,
  className = "",
}: {
  slot: Slot;
  anchor: RotatorSetting["anchor"];
  /** Admin preview: render with these values, never track. */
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
    void loadRotation(slot).then((value) => alive && setData(value));
    return () => {
      alive = false;
    };
  }, [slot, preview]);

  const ads = useMemo(() => data?.ads ?? [], [data]);
  const setting = data?.setting;
  const show = !!setting && setting.enabled && setting.anchor === anchor && ads.length > 0;

  useEffect(() => {
    if (!show || ads.length < 2 || paused) return;
    const timer = setInterval(
      () => setIndex((value) => (value + 1) % ads.length),
      Math.max(3, setting?.rotateSeconds ?? 7) * 1000,
    );
    return () => clearInterval(timer);
  }, [show, ads.length, paused, setting?.rotateSeconds]);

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

  const current = ads[index % Math.max(1, ads.length)];
  useEffect(() => {
    if (preview || !visible || !current || seen.current.has(current.id)) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    // Count after the banner has been on screen for one second.
    const timer = setTimeout(() => {
      seen.current.add(current.id);
      void track(current.id, "impression", slot);
    }, 1000);
    return () => clearTimeout(timer);
  }, [visible, current, slot, preview]);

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
        target="_blank"
        rel="noopener noreferrer sponsored"
        onClick={(event) => {
          if (preview) {
            event.preventDefault();
            return;
          }
          void track(current.id, "click", slot);
        }}
        className={`block w-full ${HEIGHTS[setting.size]}`}
      >
        <img
          key={current.id}
          src={current.creativeUrl}
          alt={current.title}
          className="h-full w-full object-cover animate-in fade-in duration-500"
          loading="lazy"
          referrerPolicy="no-referrer"
        />
      </a>
      {setting.showSponsoredLabel && (
        <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
          Sponsored{current.advertiserName ? ` · ${current.advertiserName}` : ""}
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
