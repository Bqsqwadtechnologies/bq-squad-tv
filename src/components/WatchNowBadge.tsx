import { Play } from "lucide-react";

/**
 * A clear "Watch now" call to action shown on every title card, so viewers know
 * tapping the card starts the video. The whole card stays tappable; this is the visible cue.
 */
export function WatchNowBadge({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-sm transition group-hover:bg-blue-700 ${className}`}
    >
      <Play size={11} fill="currentColor" aria-hidden="true" />
      Watch now
    </span>
  );
}
