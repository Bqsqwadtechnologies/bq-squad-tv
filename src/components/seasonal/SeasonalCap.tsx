import { useEffect, useState, type ReactNode } from "react";
import { seasonPhase, type SeasonPhase } from "./season";

function usePhase(): SeasonPhase {
  const [phase, setPhase] = useState<SeasonPhase>("none");
  useEffect(() => {
    const update = () => setPhase(seasonPhase());
    update();
    const id = window.setInterval(update, 60_000);
    return () => window.clearInterval(id);
  }, []);
  return phase;
}

function SantaHat() {
  return (
    <svg viewBox="0 0 64 52" width="100%" height="100%" aria-hidden="true">
      <path d="M6 40 C14 14 34 2 52 10 C46 16 44 24 46 38 Z" fill="#D7263D" />
      <path
        d="M52 10 C58 14 60 22 58 30"
        stroke="#D7263D"
        strokeWidth="6"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="58" cy="32" r="6" fill="#FFFFFF" />
      <rect x="2" y="36" width="50" height="12" rx="6" fill="#FFFFFF" />
    </svg>
  );
}

function PartyHat() {
  return (
    <svg viewBox="0 0 64 52" width="100%" height="100%" aria-hidden="true">
      <path d="M14 46 L32 4 L50 46 Z" fill="#F5B700" />
      <path d="M20 32 L44 32" stroke="#7B2CBF" strokeWidth="4" />
      <path d="M17 40 L47 40" stroke="#00A6FB" strokeWidth="4" />
      <circle cx="32" cy="5" r="5" fill="#FF4D6D" />
      <rect x="10" y="44" width="44" height="6" rx="3" fill="#7B2CBF" />
    </svg>
  );
}

/**
 * Puts a Christmas cap (15 Dec to New Year) or a New Year party hat (Jan–Feb) on the app name or logo.
 * The hat never catches clicks or taps and disappears completely from 1 March.
 */
export function SeasonalCap({ children, size = 22 }: { children: ReactNode; size?: number }) {
  const phase = usePhase();
  return (
    <span style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
      {children}
      {phase !== "none" ? (
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            top: -size * 0.55,
            left: -size * 0.3,
            width: size,
            height: size * 0.82,
            transform: "rotate(-18deg)",
            pointerEvents: "none",
            filter: "drop-shadow(0 1px 1px rgba(0,0,0,.25))",
            zIndex: 1,
          }}
        >
          {phase === "christmas" ? <SantaHat /> : <PartyHat />}
        </span>
      ) : null}
    </span>
  );
}
