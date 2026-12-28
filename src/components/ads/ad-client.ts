import { getActiveWebIdToken, getWebAuthHeaders } from "@/lib/firebase-web-auth";

export type ServedAd = {
  id: string;
  format: "banner" | "video" | "promo";
  /** Producer promotions: a poster banner, or a video playing the title's free trailer. */
  promoStyle?: "banner" | "video" | null;
  title: string;
  advertiserName: string;
  creativeUrl: string;
  videoUrl: string | null;
  durationSeconds: number;
  clickUrl: string | null;
  /** The button the uploader picked ("Watch now", "Buy now", "Visit"…). */
  ctaLabel?: string;
  assetId: string | null;
  viewToken: string | null;
};

export type AdSlot = "home_banner" | "web_banner" | "app_banner" | "interstitial";

export type AdSetting = {
  enabled: boolean;
  anchor: "top" | "middle" | "bottom";
  size: "compact" | "standard" | "large";
  rotateSeconds: number;
  showSponsoredLabel: boolean;
  maxAdsInRotation: number;
  frequencyMinutes: number;
  closeAfterSeconds: number;
};

export type AdPayload = { setting: AdSetting; ads: ServedAd[] };

const cache = new Map<AdSlot, Promise<AdPayload | null>>();

/** Ads for one place. Works for signed-in viewers and signed-out visitors alike. */
export function loadAds(slot: AdSlot): Promise<AdPayload | null> {
  const existing = cache.get(slot);
  if (existing) return existing;
  const pending = (async () => {
    const token = await getActiveWebIdToken().catch(() => null);
    const response = await fetch(`/api/public/v1/ads/serve?slot=${slot}&platform=web`, {
      headers: await getWebAuthHeaders(token),
      cache: "no-store",
    });
    if (!response.ok) return null;
    return (await response.json()) as AdPayload;
  })().catch(() => null);
  cache.set(slot, pending);
  // A fresh set (and fresh view tokens) on the next page visit.
  setTimeout(() => cache.delete(slot), 60_000);
  return pending;
}

/** Counts a view or a tap. Views count in real time on the advertiser's dashboard. */
export async function reportAd(ad: ServedAd, event: "impression" | "click" | "complete" | "skip") {
  if (!ad.viewToken) return;
  try {
    const token = await getActiveWebIdToken().catch(() => null);
    await fetch("/api/public/v1/ads/view", {
      method: "POST",
      headers: { ...(await getWebAuthHeaders(token)), "Content-Type": "application/json" },
      body: JSON.stringify({ token: ad.viewToken, event }),
      keepalive: true,
    });
  } catch {
    // Counting never interrupts viewing.
  }
}

/** Video ads and video promotions play as movie cards; everything else is a wide banner. */
export function isVideoAd(ad: ServedAd | undefined): boolean {
  return (
    !!ad?.videoUrl &&
    (ad.format === "video" || (ad.format === "promo" && ad.promoStyle === "video"))
  );
}

/**
 * Shares one page's ads between its many places. With enough ads every place gets its own
 * set (place 1 shows ads 1, 11, 21…; place 2 shows 2, 12, 22…); with fewer ads every place
 * still shows them all, each starting from a different one so neighbours never match.
 */
export function adsForPlace<T>(list: T[], place: number, places: number): T[] {
  if (!list.length) return [];
  const count = Math.max(1, places);
  const at = ((place % count) + count) % count;
  if (list.length >= count) return list.filter((_, i) => i % count === at);
  const start = at % list.length;
  return [...list.slice(start), ...list.slice(0, start)];
}
