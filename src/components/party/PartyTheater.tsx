import { useEffect, useRef } from "react";
import { ArrowLeftRight, ChevronUp, MicOff, X } from "lucide-react";
import type { TheaterSide } from "@/lib/party-theater-layout";

/** One person's live picture for party fullscreen. Audio is played by the call itself. */
export type TheaterTile = {
  uid: string;
  name: string;
  isMe: boolean;
  isHost: boolean;
  stream: MediaStream | null;
  camOn: boolean;
  micOn: boolean;
  inCall: boolean;
};

function LiveFace({ tile, big = false }: { tile: TheaterTile; big?: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const showVideo = !!tile.stream && tile.camOn && tile.stream.getVideoTracks().length > 0;
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== tile.stream) ref.current.srcObject = tile.stream;
  }, [tile.stream, showVideo]);
  return (
    <>
      {showVideo ? (
        <video
          ref={ref}
          autoPlay
          playsInline
          // Always silent here: the call already plays everyone's voice once.
          muted
          className="absolute inset-0 h-full w-full object-cover"
          style={tile.isMe ? { transform: "scaleX(-1)" } : undefined}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-gradient-to-br from-slate-800 to-slate-900">
          <span
            className={`grid place-items-center rounded-full bg-cyan-500/20 font-black text-cyan-200 ${big ? "h-24 w-24 text-4xl" : "h-10 w-10 text-lg"}`}
          >
            {tile.name.slice(0, 1).toUpperCase()}
          </span>
          {!tile.inCall && big ? (
            <span className="text-xs text-slate-400">Watching, not in the call</span>
          ) : null}
        </div>
      )}
      <span className="pointer-events-none absolute bottom-1 left-1 right-1 flex items-center gap-1 truncate rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white">
        {tile.micOn === false && tile.inCall ? <MicOff size={10} className="text-red-300" /> : null}
        <span className="truncate">
          {tile.isMe ? "You" : tile.name}
          {tile.isHost ? " · Host" : ""}
        </span>
      </span>
    </>
  );
}

/** A column (landscape) or row (portrait) of faces on one side of the movie. */
export function TheaterRail({
  side,
  tiles,
  spotlight,
  onSpotlight,
  onSwapSide,
  onMoveUp,
}: {
  side: TheaterSide;
  tiles: TheaterTile[];
  spotlight: string | null;
  onSpotlight: (uid: string) => void;
  onSwapSide: (uid: string) => void;
  onMoveUp: (uid: string) => void;
}) {
  if (!tiles.length) return null;
  return (
    <div
      className="flex shrink-0 gap-1.5 bg-black p-1.5 landscape:h-full landscape:w-[17vw] landscape:max-w-[220px] landscape:min-w-[96px] landscape:flex-col landscape:justify-center portrait:h-[17vh] portrait:w-full portrait:flex-row portrait:justify-center"
      aria-label={side === "left" ? "Watchers on the left" : "Watchers on the right"}
    >
      {tiles.map((tile, i) => (
        <div
          key={tile.uid}
          className={`group relative min-h-0 min-w-0 overflow-hidden rounded-xl border-2 bg-slate-900 landscape:max-h-[48%] landscape:w-full landscape:flex-1 portrait:h-full portrait:max-w-[30%] portrait:flex-1 ${spotlight === tile.uid ? "border-cyan-400" : "border-white/10"}`}
        >
          <button
            type="button"
            onClick={() => onSpotlight(tile.uid)}
            className="absolute inset-0 block h-full w-full"
            aria-label={`Show ${tile.isMe ? "yourself" : tile.name} bigger`}
          >
            <LiveFace tile={tile} />
          </button>
          <div className="absolute right-1 top-1 flex gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
            {i > 0 ? (
              <button
                type="button"
                onClick={() => onMoveUp(tile.uid)}
                className="grid h-6 w-6 place-items-center rounded-full bg-black/70 text-white"
                aria-label="Move up"
                title="Move up"
              >
                <ChevronUp size={13} />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onSwapSide(tile.uid)}
              className="grid h-6 w-6 place-items-center rounded-full bg-black/70 text-white"
              aria-label="Move to the other side"
              title="Move to the other side"
            >
              <ArrowLeftRight size={12} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The tapped person, large: half of the screen next to the movie. */
export function TheaterSpotlight({
  tile,
  onClose,
}: {
  tile: TheaterTile | null;
  onClose: () => void;
}) {
  if (!tile) return null;
  return (
    <div className="relative shrink-0 overflow-hidden bg-slate-950 landscape:h-full landscape:w-[38vw] portrait:h-[38vh] portrait:w-full">
      <LiveFace tile={tile} big />
      <button
        type="button"
        onClick={onClose}
        className="absolute right-2 top-2 grid h-9 w-9 place-items-center rounded-full bg-black/70 text-white hover:bg-black/90"
        aria-label="Make smaller again"
      >
        <X size={18} />
      </button>
    </div>
  );
}
