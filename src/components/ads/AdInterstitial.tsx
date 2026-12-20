import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { loadAds, reportAd, type AdSetting, type ServedAd } from "./ad-client";

const LAST_SHOWN_KEY = "bqsqwad.ads.popup.lastShownAt";

/**
 * The pop-up ad in the middle of the screen (video or image), for everyone.
 * It shows at most once every `frequencyMinutes` per browser, can be closed after
 * `closeAfterSeconds`, and counts its view after it has been on screen for 2 seconds.
 */
export function AdInterstitial({
  delaySeconds = 4,
  preview,
  onClosePreview,
}: {
  delaySeconds?: number;
  preview?: { setting: AdSetting; ad: ServedAd };
  onClosePreview?: () => void;
}) {
  const [ad, setAd] = useState<ServedAd | null>(preview?.ad ?? null);
  const [setting, setSetting] = useState<AdSetting | null>(preview?.setting ?? null);
  const [open, setOpen] = useState(!!preview);
  const [wait, setWait] = useState(preview?.setting.closeAfterSeconds ?? 5);
  const counted = useRef(false);

  useEffect(() => {
    if (preview) return;
    let alive = true;
    const timer = setTimeout(() => {
      void loadAds("interstitial").then((data) => {
        if (!alive || !data?.setting.enabled || data.ads.length === 0) return;
        try {
          const last = Number(localStorage.getItem(LAST_SHOWN_KEY) ?? 0);
          if (Date.now() - last < data.setting.frequencyMinutes * 60_000) return;
          localStorage.setItem(LAST_SHOWN_KEY, String(Date.now()));
        } catch {
          // Private browsing: still show, once per page.
        }
        setSetting(data.setting);
        setAd(data.ads[0] ?? null);
        setWait(data.setting.closeAfterSeconds);
        setOpen(true);
      });
    }, delaySeconds * 1000);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [delaySeconds, preview]);

  useEffect(() => {
    if (!open || wait <= 0) return;
    const timer = setTimeout(() => setWait((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [open, wait]);

  useEffect(() => {
    if (!open || !ad || preview || counted.current) return;
    const timer = setTimeout(() => {
      counted.current = true;
      void reportAd(ad, "impression");
    }, 2000);
    return () => clearTimeout(timer);
  }, [open, ad, preview]);

  if (!open || !ad || !setting) return null;
  const close = () => {
    setOpen(false);
    if (preview) onClosePreview?.();
    else if (ad.format === "video") void reportAd(ad, wait > 0 ? "skip" : "complete");
  };
  const isVideo = ad.format === "video" && !!ad.videoUrl;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Sponsored"
    >
      <div className="relative w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center justify-between px-3 py-2 text-xs">
          {setting.showSponsoredLabel ? (
            <span className="font-semibold uppercase tracking-wide text-muted-foreground">
              {ad.format === "promo" ? "Promoted" : "Sponsored"}
              {ad.advertiserName ? ` · ${ad.advertiserName}` : ""}
            </span>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={close}
            disabled={wait > 0}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold hover:bg-muted disabled:opacity-60"
            aria-label="Close ad"
          >
            {wait > 0 ? `Close in ${wait}` : <X className="h-4 w-4" />}
          </button>
        </div>
        <a
          href={ad.clickUrl ?? undefined}
          target={ad.format === "promo" ? undefined : "_blank"}
          rel="noopener noreferrer sponsored"
          onClick={(event) => {
            if (preview) {
              event.preventDefault();
              return;
            }
            void reportAd(ad, "click");
          }}
          className="block aspect-video w-full bg-black"
        >
          {isVideo ? (
            <video
              src={ad.videoUrl ?? undefined}
              poster={ad.creativeUrl}
              className="h-full w-full object-contain"
              autoPlay
              muted
              playsInline
              controls
              onEnded={() => setWait(0)}
            />
          ) : (
            <img
              src={ad.creativeUrl}
              alt={ad.title}
              className="h-full w-full object-cover"
              referrerPolicy="no-referrer"
            />
          )}
        </a>
        <div className="flex items-center justify-between gap-3 px-3 py-2">
          <p className="truncate text-sm font-semibold">{ad.title}</p>
          <a
            href="/advertise"
            className="shrink-0 text-xs font-semibold text-primary hover:underline"
          >
            Advertise with us
          </a>
        </div>
      </div>
    </div>
  );
}
