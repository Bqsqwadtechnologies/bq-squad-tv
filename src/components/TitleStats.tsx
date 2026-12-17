import { Eye, Star, ThumbsUp } from "lucide-react";

type TitleStatsProps = {
  viewsCount?: number | null | undefined;
  likesCount?: number | null | undefined;
  averageStars?: number | null | undefined;
  ratingCount?: number | null | undefined;
  /** "light" for white cards, "dark" for cards drawn over a poster. */
  tone?: "light" | "dark";
  className?: string;
};

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

function count(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Views, likes and star rating shown under every title card, so viewers can see how a title
 * is doing before they press play. Zeros are shown too, so the row is always there.
 */
export function TitleStats({
  viewsCount,
  likesCount,
  averageStars,
  ratingCount,
  tone = "light",
  className = "",
}: TitleStatsProps) {
  const views = count(viewsCount);
  const likes = count(likesCount);
  const ratings = count(ratingCount);
  const stars =
    typeof averageStars === "number" && Number.isFinite(averageStars)
      ? Math.max(0, Math.min(5, averageStars))
      : 0;
  const muted = tone === "dark" ? "text-slate-300" : "text-slate-500";
  return (
    <div
      className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-semibold ${muted} ${className}`}
    >
      <span className="inline-flex items-center gap-1" title={`${views.toLocaleString()} views`}>
        <Eye size={12} aria-hidden="true" />
        <span>{compact.format(views)}</span>
        <span className="sr-only">views</span>
      </span>
      <span className="inline-flex items-center gap-1" title={`${likes.toLocaleString()} likes`}>
        <ThumbsUp size={12} aria-hidden="true" />
        <span>{compact.format(likes)}</span>
        <span className="sr-only">likes</span>
      </span>
      <span
        className="inline-flex items-center gap-1 text-amber-500"
        title={
          ratings > 0 ? `${stars.toFixed(1)} out of 5 from ${ratings} ratings` : "No ratings yet"
        }
      >
        <Star size={12} fill="currentColor" aria-hidden="true" />
        <span>{ratings > 0 ? stars.toFixed(1) : "–"}</span>
        <span className={muted}>({compact.format(ratings)})</span>
        <span className="sr-only">rating</span>
      </span>
    </div>
  );
}
