import { useEffect, useMemo, useRef, useState } from "react";
import {
  celebratedYear,
  christmasLetter,
  msUntilNewYear,
  NEW_YEAR_GREETINGS_ENABLED,
  newYearLetter,
  seasonPhase,
  type SeasonPhase,
} from "./season";

export type ParticleKind = "snow" | "petal" | "star" | "confetti";

export interface SeasonalLayerProps {
  appName: string;
  /** Particles for the Christmas season. The New Year season always adds confetti and stars. */
  christmasParticles?: ParticleKind[];
  accent?: string;
  /** How many particles fall at once on a large screen. */
  density?: number;
}

const COUNTDOWN_SECONDS = 20;
const SPLASH_MS = 12_000;
const UPDATE_CHECK_MS = 10 * 60_000;
const SPLASH_KINDS: ParticleKind[] = ["confetti", "star"];

function canNotify(): boolean {
  return (
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "granted"
  );
}

function notify(title: string, body: string, tag: string) {
  if (!canNotify()) return;
  try {
    new Notification(title, {
      body,
      tag,
      icon: "/favicon.ico",
      silent: tag.startsWith("countdown"),
    });
  } catch {
    // Some mobile browsers only allow notifications from a service worker.
  }
}

function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private browsing can block storage; the greeting simply shows again next visit.
  }
}

/* ---------------- falling snow, flowers, stars and confetti ---------------- */

interface Particle {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  rot: number;
  vr: number;
  kind: ParticleKind;
  color: string;
}

const PETAL_COLORS = ["#FFB3C6", "#FF8FAB", "#FFC8DD", "#FFE5EC"];
const CONFETTI_COLORS = ["#F5B700", "#FF4D6D", "#00A6FB", "#7B2CBF", "#38B000"];

function pick<T>(items: readonly T[], fallback: T): T {
  return items[Math.floor(Math.random() * items.length)] ?? fallback;
}

function ParticleCanvas({ kinds, density }: { kinds: ParticleKind[]; density: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || kinds.length === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let width = 0;
    let height = 0;
    let particles: Particle[] = [];
    const make = (initial: boolean): Particle => {
      const kind = pick(kinds, "snow");
      const r = kind === "snow" ? 1.5 + Math.random() * 2.5 : 3 + Math.random() * 4;
      return {
        x: Math.random() * width,
        y: initial ? Math.random() * height : -10,
        r,
        vy: 0.3 + Math.random() * (kind === "snow" ? 0.8 : 0.6),
        vx: -0.3 + Math.random() * 0.6,
        rot: Math.random() * Math.PI * 2,
        vr: -0.02 + Math.random() * 0.04,
        kind,
        color:
          kind === "petal"
            ? pick(PETAL_COLORS, "#FFB3C6")
            : kind === "confetti"
              ? pick(CONFETTI_COLORS, "#F5B700")
              : kind === "star"
                ? "#FFD166"
                : "#FFFFFF",
      };
    };
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const target = Math.round((density * Math.min(width, 1400)) / 1400) * (reduced ? 0.3 : 1);
      particles = Array.from({ length: Math.max(6, Math.round(target)) }, () => make(true));
    };
    resize();
    window.addEventListener("resize", resize);
    let frame = 0;
    let t = 0;
    const draw = () => {
      t += 1;
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        p.y += p.vy;
        p.x += p.vx + Math.sin((t + p.r * 40) / 60) * 0.3;
        p.rot += p.vr;
        if (p.y > height + 12 || p.x < -20 || p.x > width + 20) Object.assign(p, make(false));
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = p.kind === "snow" ? 0.75 : 0.6;
        ctx.fillStyle = p.color;
        if (p.kind === "snow") {
          ctx.shadowColor = "rgba(0,0,0,0.25)";
          ctx.shadowBlur = 2;
          ctx.beginPath();
          ctx.arc(0, 0, p.r, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.kind === "petal") {
          ctx.beginPath();
          ctx.ellipse(0, 0, p.r, p.r * 0.55, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.kind === "confetti") {
          ctx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
        } else {
          ctx.beginPath();
          for (let i = 0; i < 5; i++) {
            const a = (i * 4 * Math.PI) / 5 - Math.PI / 2;
            ctx.lineTo(Math.cos(a) * p.r, Math.sin(a) * p.r);
          }
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      frame = window.requestAnimationFrame(draw);
    };
    frame = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
    };
  }, [kinds, density]);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      style={{ position: "fixed", inset: 0, pointerEvents: "none", zIndex: 30 }}
    />
  );
}

/* ---------------- "a new update is out" ---------------- */

function useNewVersionAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let baseline: string | null = null;
    let stopped = false;
    const check = async () => {
      if (stopped) return;
      try {
        const res = await fetch("/", { cache: "no-store", headers: { Accept: "text/html" } });
        if (!res.ok) return;
        const html = await res.text();
        const assets = Array.from(html.matchAll(/\/assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g))
          .map((m) => m[0])
          .sort()
          .join("|");
        if (!assets) return;
        if (baseline === null) baseline = assets;
        else if (assets !== baseline) {
          setAvailable(true);
          stopped = true;
        }
      } catch {
        // Offline: try again later.
      }
    };
    void check();
    const id = window.setInterval(check, UPDATE_CHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return available;
}

/* ---------------- main layer ---------------- */

/**
 * Seasonal decorations and greetings for the whole site:
 * - from 15 December: falling snow (and flowers or stars), plus a short Christmas letter;
 * - the last 20 seconds before the New Year (viewer's own clock): a 20-to-1 countdown,
 *   also sent as notifications when the site is open in a background tab;
 * - midnight: a Happy New Year splash with the new year;
 * - January and February: New Year look and letter; everything is gone from 1 March;
 * - any time: a small "new update is out" bar when a newer version of the site is published.
 * Nothing here catches clicks or taps except the small buttons on the cards themselves.
 */
export function SeasonalLayer({
  appName,
  christmasParticles = ["snow"],
  accent = "#D7263D",
  density = 40,
}: SeasonalLayerProps) {
  const [mounted, setMounted] = useState(false);
  const [phase, setPhase] = useState<SeasonPhase>("none");
  const [countdown, setCountdown] = useState<number | null>(null);
  const [splashYear, setSplashYear] = useState<number | null>(null);
  const [letter, setLetter] = useState<{ title: string; body: string } | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
    "unsupported",
  );
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const updateAvailable = useNewVersionAvailable();
  const updateNotified = useRef(false);
  const christmasKey = christmasParticles.join(",");
  const kinds = useMemo<ParticleKind[]>(
    () =>
      phase === "christmas"
        ? (christmasKey.split(",") as ParticleKind[])
        : phase === "newyear"
          ? ["confetti", "star", "snow"]
          : [],
    [phase, christmasKey],
  );

  useEffect(() => {
    setMounted(true);
    if ("Notification" in window) setPermission(Notification.permission);
  }, []);

  // Season, countdown and splash: checked every second against the viewer's clock.
  useEffect(() => {
    let lastSent = -1;
    let splashUntil = 0;
    const tick = () => {
      const now = new Date();
      setPhase(seasonPhase(now));
      const left = msUntilNewYear(now);
      const secondsLeft = Math.ceil(left / 1000);
      if (
        NEW_YEAR_GREETINGS_ENABLED &&
        now.getMonth() === 11 &&
        now.getDate() === 31 &&
        secondsLeft <= COUNTDOWN_SECONDS &&
        secondsLeft >= 1
      ) {
        setCountdown(secondsLeft);
        if (secondsLeft !== lastSent && document.visibilityState === "hidden") {
          lastSent = secondsLeft;
          notify(
            appName + " New Year countdown",
            secondsLeft + "… " + (now.getFullYear() + 1) + " is almost here!",
            "countdown-" + appName,
          );
        }
      } else {
        setCountdown(null);
      }
      const isNewYearMoment =
        now.getMonth() === 0 &&
        now.getDate() === 1 &&
        now.getHours() === 0 &&
        now.getMinutes() === 0 &&
        now.getSeconds() < 12;
      if (NEW_YEAR_GREETINGS_ENABLED && isNewYearMoment && splashUntil === 0) {
        splashUntil = Date.now() + SPLASH_MS;
        const year = now.getFullYear();
        setSplashYear(year);
        const l = newYearLetter(appName, year);
        notify("🎆 " + l.title, l.body, "newyear-" + appName);
        storageSet("bq-seasonal-letter-newyear", String(year));
      }
      if (splashUntil !== 0 && Date.now() > splashUntil) {
        setSplashYear(null);
        splashUntil = -1;
      }
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [appName]);

  // Christmas / New Year letter: once per season per year.
  useEffect(() => {
    if (phase === "none") return;
    const year = celebratedYear();
    const key = "bq-seasonal-letter-" + phase;
    if (storageGet(key) === String(year)) return;
    const l = phase === "christmas" ? christmasLetter(appName) : newYearLetter(appName, year);
    const show = window.setTimeout(() => {
      setLetter(l);
      storageSet(key, String(year));
      notify(
        (phase === "christmas" ? "🎄 " : "🎆 ") + l.title,
        l.body,
        "letter-" + phase + "-" + appName,
      );
    }, 2500);
    return () => window.clearTimeout(show);
  }, [phase, appName]);

  useEffect(() => {
    if (!letter) return;
    const hide = window.setTimeout(() => setLetter(null), 20_000);
    return () => window.clearTimeout(hide);
  }, [letter]);

  useEffect(() => {
    if (updateAvailable && !updateNotified.current && document.visibilityState === "hidden") {
      updateNotified.current = true;
      notify(
        "A new update of " + appName + " is out",
        "Open " + appName + " to get the latest version.",
        "update-" + appName,
      );
    }
  }, [updateAvailable, appName]);

  if (!mounted) return null;

  const gold = "#F5B700";

  return (
    <>
      {kinds.length > 0 ? (
        <ParticleCanvas
          kinds={kinds}
          density={phase === "newyear" ? Math.round(density * 0.6) : density}
        />
      ) : null}

      {countdown !== null ? (
        <div
          aria-live="polite"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 60,
            pointerEvents: "none",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            background:
              "radial-gradient(circle, rgba(10,10,40,.55), rgba(10,10,40,.15) 70%, transparent)",
            color: "#fff",
            textShadow: "0 4px 24px rgba(0,0,0,.6)",
            fontFamily: "inherit",
          }}
        >
          <div
            style={{
              fontSize: "clamp(14px,2.5vw,22px)",
              letterSpacing: 4,
              textTransform: "uppercase",
              opacity: 0.9,
            }}
          >
            Counting down to {new Date().getFullYear() + 1}
          </div>
          <div
            key={countdown}
            style={{
              fontSize: "clamp(96px,22vw,240px)",
              fontWeight: 900,
              lineHeight: 1,
              color: gold,
              animation: "bqSeasonPop .9s ease-out",
            }}
          >
            {countdown}
          </div>
          <div style={{ fontSize: "clamp(12px,2vw,18px)", opacity: 0.85 }}>{appName}</div>
        </div>
      ) : null}

      {splashYear !== null ? (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 60,
            pointerEvents: "none",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            padding: 24,
            background:
              "radial-gradient(circle at 50% 40%, rgba(123,44,191,.75), rgba(10,10,40,.85))",
            color: "#fff",
            animation: "bqSeasonFade 12s ease-in-out forwards",
          }}
        >
          <ParticleCanvas kinds={SPLASH_KINDS} density={140} />
          <div style={{ fontSize: "clamp(36px,8vw,88px)", fontWeight: 900, lineHeight: 1.05 }}>
            🎆 Happy New Year 🎆
          </div>
          <div
            style={{
              fontSize: "clamp(72px,18vw,200px)",
              fontWeight: 900,
              color: gold,
              lineHeight: 1,
              textShadow: "0 6px 30px rgba(245,183,0,.6)",
            }}
          >
            {splashYear}
          </div>
          <p
            style={{
              maxWidth: 640,
              marginTop: 16,
              fontSize: "clamp(14px,2.4vw,20px)",
              lineHeight: 1.5,
            }}
          >
            {newYearLetter(appName, splashYear).body}
          </p>
        </div>
      ) : null}

      {letter && countdown === null && splashYear === null ? (
        <div
          role="status"
          style={{
            position: "fixed",
            left: 16,
            bottom: 96,
            zIndex: 55,
            maxWidth: 340,
            borderRadius: 18,
            padding: "16px 18px",
            background:
              phase === "christmas"
                ? "linear-gradient(135deg,#0B6E4F,#14452F)"
                : "linear-gradient(135deg,#3C096C,#240046)",
            color: "#fff",
            boxShadow: "0 12px 40px rgba(0,0,0,.35)",
            border: "2px solid " + (phase === "christmas" ? accent : gold),
            fontSize: 14,
            lineHeight: 1.5,
            animation: "bqSeasonSlide .5s ease-out",
          }}
        >
          <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 6 }}>
            {phase === "christmas" ? "🎄 " : "🎆 "}
            {letter.title}
          </div>
          <div>{letter.body}</div>
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            {permission === "default" ? (
              <button
                type="button"
                onClick={() => {
                  void Notification.requestPermission().then(setPermission);
                }}
                style={{
                  background: gold,
                  color: "#1a1a1a",
                  border: 0,
                  borderRadius: 999,
                  padding: "6px 12px",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                Get festive alerts
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setLetter(null)}
              style={{
                background: "rgba(255,255,255,.15)",
                color: "#fff",
                border: 0,
                borderRadius: 999,
                padding: "6px 12px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Thank you
            </button>
          </div>
        </div>
      ) : null}

      {updateAvailable && !updateDismissed ? (
        <div
          role="status"
          style={{
            position: "fixed",
            top: 12,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 70,
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "8px 10px 8px 16px",
            borderRadius: 999,
            background: "#111827",
            color: "#fff",
            boxShadow: "0 8px 30px rgba(0,0,0,.3)",
            fontSize: 14,
            maxWidth: "calc(100vw - 24px)",
          }}
        >
          <span>A new update of {appName} is out.</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              background: accent,
              color: "#fff",
              border: 0,
              borderRadius: 999,
              padding: "6px 12px",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            Update now
          </button>
          <button
            type="button"
            aria-label="Later"
            onClick={() => setUpdateDismissed(true)}
            style={{
              background: "transparent",
              color: "#fff",
              border: 0,
              padding: "4px 8px",
              cursor: "pointer",
              opacity: 0.7,
            }}
          >
            ✕
          </button>
        </div>
      ) : null}

      <style>{`
        @keyframes bqSeasonPop { from { transform: scale(1.6); opacity: 0 } to { transform: scale(1); opacity: 1 } }
        @keyframes bqSeasonFade { 0% { opacity: 0 } 8% { opacity: 1 } 85% { opacity: 1 } 100% { opacity: 0 } }
        @keyframes bqSeasonSlide { from { transform: translateY(20px); opacity: 0 } to { transform: none; opacity: 1 } }
      `}</style>
    </>
  );
}
