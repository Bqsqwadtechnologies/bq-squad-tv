import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

/**
 * Cinematic poster wall behind sign-in and sign-up.
 *
 * Tilted columns of top-rated, trending and hand-picked posters drift slowly in opposite
 * directions. Now and then (not all the time) one poster fades into another title, and
 * once in a while one lifts forward to show its title and star rating.
 * Motion stops for viewers who ask their device to reduce motion and while the tab is hidden.
 */

export type PosterWallItem = {
  id: string;
  title: string;
  posterUrl: string;
  averageStars: number;
  ratingCount: number;
  source?: "picked" | "top_rated" | "trending";
};

const CACHE_KEY = "bq:auth-backdrop:v1";
const CACHE_TTL_MS = 10 * 60_000;
const SWAP_MIN_MS = 8_000;
const SWAP_MAX_MS = 12_000;
const SPOTLIGHT_MIN_MS = 20_000;
const SPOTLIGHT_MAX_MS = 30_000;
const SPOTLIGHT_HOLD_MS = 4_200;
const PER_COLUMN = 6;

/** Brand-coloured stand-ins so the wall is never empty (new catalogue or offline). */
const FALLBACK_GRADIENTS = [
  "linear-gradient(160deg,#0ea5e9 0%,#1e3a8a 55%,#030b2a 100%)",
  "linear-gradient(200deg,#f97316 0%,#7c2d12 50%,#030b2a 100%)",
  "linear-gradient(170deg,#a855f7 0%,#3b0764 55%,#030b2a 100%)",
  "linear-gradient(190deg,#22d3ee 0%,#0e7490 45%,#020617 100%)",
  "linear-gradient(150deg,#ef4444 0%,#450a0a 55%,#030b2a 100%)",
  "linear-gradient(210deg,#facc15 0%,#854d0e 50%,#030b2a 100%)",
  "linear-gradient(165deg,#10b981 0%,#064e3b 55%,#030b2a 100%)",
  "linear-gradient(185deg,#3b82f6 0%,#312e81 50%,#030b2a 100%)",
];

type Slot = { item: PosterWallItem | null; fallback: number };

function randomBetween(min: number, max: number) {
  return Math.round(min + Math.random() * (max - min));
}

function shuffle<T>(list: T[]): T[] {
  const next = [...list];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j] as T, next[i] as T];
  }
  return next;
}

function readCache(): PosterWallItem[] | null {
  try {
    const raw = window.sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; items: PosterWallItem[] };
    if (!parsed || Date.now() - parsed.at > CACHE_TTL_MS || !Array.isArray(parsed.items)) {
      return null;
    }
    return parsed.items;
  } catch {
    return null;
  }
}

function writeCache(items: PosterWallItem[]) {
  try {
    window.sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), items }));
  } catch {
    /* storage full or blocked: the wall still works */
  }
}

function isSafePoster(item: unknown): item is PosterWallItem {
  if (!item || typeof item !== "object") return false;
  const row = item as Record<string, unknown>;
  return (
    typeof row["id"] === "string" &&
    typeof row["title"] === "string" &&
    typeof row["posterUrl"] === "string" &&
    /^https:\/\//i.test(row["posterUrl"])
  );
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return reduced;
}

function useColumnCount(): number {
  const [count, setCount] = useState(3);
  useEffect(() => {
    const update = () => {
      const w = window.innerWidth;
      setCount(w >= 1280 ? 6 : w >= 1024 ? 5 : w >= 640 ? 4 : 3);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return count;
}

function Stars({ value }: { value: number }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-bold text-amber-300 ring-1 ring-amber-300/40">
      <span aria-hidden="true">★</span>
      {value > 0 ? value.toFixed(1) : "New"}
    </span>
  );
}

function PosterTile({
  slot,
  spotlight,
  slotKey,
}: {
  slot: Slot;
  spotlight: boolean;
  slotKey: string;
}) {
  // Two layers: the old poster stays while the new one fades in on top.
  const [layers, setLayers] = useState<Slot[]>([slot]);
  const current = layers[layers.length - 1] as Slot;

  useEffect(() => {
    const last = layers[layers.length - 1];
    if (last?.item?.id === slot.item?.id && last?.fallback === slot.fallback) return;
    setLayers((prev) => [prev[prev.length - 1] as Slot, slot]);
    const timer = window.setTimeout(() => setLayers([slot]), 1_400);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot.item?.id, slot.fallback]);

  return (
    <div
      data-poster-slot={slotKey}
      className={
        "bq-poster-tile relative aspect-[2/3] w-full overflow-hidden rounded-2xl bg-[#0a1438] shadow-[0_18px_40px_-12px_rgba(0,0,0,0.85)] ring-1 ring-white/10 transition-[transform,filter,box-shadow] duration-700 ease-out " +
        (spotlight
          ? "bq-poster-spotlight z-10 scale-[1.14] brightness-110 saturate-125 ring-2 ring-cyan-300/70 shadow-[0_0_60px_8px_rgba(34,211,238,0.35)]"
          : "brightness-[0.62] saturate-[0.9]")
      }
    >
      {layers.map((layer, index) => (
        <div
          key={(layer.item?.id ?? "f" + layer.fallback) + ":" + index}
          className={"absolute inset-0 " + (index > 0 ? "bq-poster-fade-in" : "")}
        >
          {layer.item ? (
            <img
              src={layer.item.posterUrl}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          ) : (
            <div
              className="flex h-full w-full items-end justify-center pb-6"
              style={{ background: FALLBACK_GRADIENTS[layer.fallback % FALLBACK_GRADIENTS.length] }}
            >
              <img
                src="/brand/icon-mark.png"
                alt=""
                aria-hidden="true"
                className="h-10 w-10 opacity-40 mix-blend-screen"
              />
            </div>
          )}
        </div>
      ))}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-white/5" />
      {spotlight && current.item && (
        <div className="bq-poster-caption absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-3 pt-10">
          <p className="line-clamp-2 text-sm font-extrabold leading-tight text-white drop-shadow">
            {current.item.title}
          </p>
          <div className="mt-1.5 flex items-center gap-1.5">
            <Stars value={current.item.averageStars} />
            {current.item.source === "trending" && (
              <span className="rounded-full bg-rose-500/80 px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-white">
                Trending
              </span>
            )}
            {current.item.source === "top_rated" && (
              <span className="rounded-full bg-cyan-400/80 px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-[#031039]">
                Top rated
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function PosterWall({ className = "" }: { className?: string }) {
  const [items, setItems] = useState<PosterWallItem[]>([]);
  const reducedMotion = usePrefersReducedMotion();
  const columns = useColumnCount();
  const [slots, setSlots] = useState<Slot[]>([]);
  const [spotlightKey, setSpotlightKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const tiltRef = useRef<HTMLDivElement | null>(null);
  const [hidden, setHidden] = useState(false);
  const slotsRef = useRef<Slot[]>([]);
  slotsRef.current = slots;

  // Load posters: session cache first so the wall appears at once on return visits.
  useEffect(() => {
    let active = true;
    const cached = readCache();
    if (cached) setItems(cached);
    const controller = new AbortController();
    fetch("/api/public/v1/catalog/auth-backdrop", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { items?: unknown[] } | null) => {
        if (!active || !body || !Array.isArray(body.items)) return;
        const safe = body.items.filter(isSafePoster);
        writeCache(safe);
        setItems(safe);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  // Fill every slot: real posters (shuffled each visit) first, brand tiles for any gap.
  const pool = useMemo(() => shuffle(items), [items]);
  useEffect(() => {
    const total = columns * PER_COLUMN;
    const next: Slot[] = [];
    for (let i = 0; i < total; i += 1) {
      const item = pool.length > 0 ? (pool[i % pool.length] as PosterWallItem) : null;
      // With few posters, sprinkle brand tiles so the same poster does not sit side by side.
      const useFallback = pool.length === 0 || (pool.length < total / 2 && i % 3 === 2);
      next.push({ item: useFallback ? null : item, fallback: i });
    }
    setSlots(next);
  }, [pool, columns]);

  // Pause everything while the tab is hidden.
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  // Now and then, one poster fades into another title that is not on screen yet.
  useEffect(() => {
    if (reducedMotion || hidden || pool.length < 2) return;
    let timer = 0;
    const tick = () => {
      setSlots((prev) => {
        if (prev.length === 0) return prev;
        const shown = new Set(prev.map((slot) => slot.item?.id));
        const unseen = pool.filter((item) => !shown.has(item.id));
        const candidates = unseen.length > 0 ? unseen : pool;
        const index = Math.floor(Math.random() * prev.length);
        const replacement = candidates[Math.floor(Math.random() * candidates.length)] ?? null;
        if (!replacement || prev[index]?.item?.id === replacement.id) return prev;
        // Preload so the fade never shows an empty frame.
        const img = new Image();
        img.src = replacement.posterUrl;
        const next = [...prev];
        next[index] = { item: replacement, fallback: prev[index]?.fallback ?? index };
        return next;
      });
      timer = window.setTimeout(tick, randomBetween(SWAP_MIN_MS, SWAP_MAX_MS));
    };
    timer = window.setTimeout(tick, randomBetween(SWAP_MIN_MS, SWAP_MAX_MS));
    return () => window.clearTimeout(timer);
  }, [pool, reducedMotion, hidden]);

  // Once in a while, a poster in clear view lifts forward with its title and rating.
  useEffect(() => {
    if (reducedMotion || hidden || pool.length === 0) return;
    let timer = 0;
    let clear = 0;
    const tick = () => {
      const root = rootRef.current;
      if (root) {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const tiles = [...root.querySelectorAll<HTMLElement>("[data-poster-slot]")].filter((el) => {
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          // Upper part of the screen, away from the form, fully on screen.
          return r.top > 8 && r.bottom < vh * 0.62 && cx > vw * 0.08 && cx < vw * 0.92 && cy > 0;
        });
        const withPoster = tiles.filter((el) => {
          const key = el.dataset["posterSlot"] ?? "";
          const slotIndex = Number(key.split(":")[1]);
          return slotsRef.current[slotIndex]?.item;
        });
        const pick = withPoster[Math.floor(Math.random() * withPoster.length)];
        if (pick) {
          setSpotlightKey(pick.dataset["posterSlot"] ?? null);
          clear = window.setTimeout(() => setSpotlightKey(null), SPOTLIGHT_HOLD_MS);
        }
      }
      timer = window.setTimeout(tick, randomBetween(SPOTLIGHT_MIN_MS, SPOTLIGHT_MAX_MS));
    };
    // First moment comes a little sooner so visitors notice it.
    timer = window.setTimeout(tick, 6_000);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(clear);
    };
  }, [pool, reducedMotion, hidden]);

  // Gentle parallax: follows the mouse on desktop and the tilt of a phone.
  useEffect(() => {
    if (reducedMotion) return;
    const el = tiltRef.current;
    if (!el) return;
    let frame = 0;
    let tx = 0;
    let ty = 0;
    const apply = () => {
      frame = 0;
      el.style.setProperty("--bq-px", tx.toFixed(2) + "px");
      el.style.setProperty("--bq-py", ty.toFixed(2) + "px");
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(apply);
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      tx = (event.clientX / window.innerWidth - 0.5) * -24;
      ty = (event.clientY / window.innerHeight - 0.5) * -18;
      schedule();
    };
    const onTilt = (event: DeviceOrientationEvent) => {
      if (event.gamma == null || event.beta == null) return;
      tx = Math.max(-1, Math.min(1, event.gamma / 30)) * -16;
      ty = Math.max(-1, Math.min(1, (event.beta - 45) / 30)) * -12;
      schedule();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("deviceorientation", onTilt, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("deviceorientation", onTilt);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [reducedMotion]);

  const columnSlots: Array<Array<{ slot: Slot; index: number }>> = Array.from(
    { length: columns },
    () => [],
  );
  slots.forEach((slot, index) => {
    columnSlots[index % columns]?.push({ slot, index });
  });

  const paused = hidden || reducedMotion;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      data-testid="poster-wall"
      className={
        "pointer-events-none fixed inset-0 overflow-hidden bg-[#020617] " +
        (paused ? "bq-poster-wall-paused " : "") +
        className
      }
    >
      <div
        ref={tiltRef}
        className="bq-poster-wall-tilt absolute left-1/2 top-1/2 flex gap-3 sm:gap-4"
        style={{ width: "150vmax" } as CSSProperties}
      >
        {columnSlots.map((column, columnIndex) => {
          const direction = columnIndex % 2 === 0 ? "up" : "down";
          const duration = 70 + ((columnIndex * 17) % 40);
          return (
            <div
              key={columnIndex}
              className="flex-1"
              style={{ marginTop: columnIndex % 2 === 0 ? 0 : "-12%" }}
            >
              <div
                className={"bq-poster-column flex flex-col gap-3 sm:gap-4 bq-drift-" + direction}
                style={{ animationDuration: duration + "s" } as CSSProperties}
              >
                {/* Each column is drawn twice so the drift loops without a seam. */}
                {[0, 1].map((copy) =>
                  column.map(({ slot, index }) => (
                    <PosterTile
                      key={copy + ":" + index}
                      slot={slot}
                      slotKey={copy + ":" + index}
                      spotlight={spotlightKey === copy + ":" + index}
                    />
                  )),
                )}
              </div>
            </div>
          );
        })}
      </div>
      {/* Readability: brand glow, vignette and a deep fade under the form. */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(34,211,238,0.18),transparent_60%)]" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_left,rgba(59,130,246,0.22),transparent_55%)]" />
      <div className="absolute inset-0 bg-gradient-to-b from-[#020617]/70 via-[#020617]/10 to-transparent [height:22%]" />
      <div className="absolute inset-0 bg-gradient-to-t from-[#020617] via-[#020617]/85 via-45% to-transparent" />
      <div className="absolute inset-0 shadow-[inset_0_0_160px_40px_rgba(2,6,23,0.9)]" />
    </div>
  );
}
