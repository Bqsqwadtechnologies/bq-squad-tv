import { Link } from "@tanstack/react-router";
import { Film, Play, Star } from "lucide-react";
import type { ReactNode } from "react";

export type NumberedItem = {
  id: string;
  title: string;
  producerName?: string | null;
  channelTitle?: string | null;
  posterUrl: string | null;
  averageStars?: number;
  ratingCount?: number;
};

/**
 * Horizontal row of numbered title cards (1, 2, 3 …) — used for Top Rated on the home screen
 * and for search results (PLAN.md §6b, §7). Each card has the poster, name, producer, star
 * rating and a Play button. Works with arrow keys and the TV remote: every card is focusable.
 */
export function NumberedRail({
  title,
  subtitle,
  items,
  action,
  tone = "light",
  className = "mt-10 sm:mt-12",
}: {
  title: string;
  subtitle?: string;
  items: NumberedItem[];
  action?: ReactNode;
  tone?: "light" | "dark";
  className?: string;
}) {
  if (items.length === 0) return null;
  const dark = tone === "dark";
  return (
    <section className={className} aria-label={title}>
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className={`text-lg font-bold sm:text-xl ${dark ? "text-white" : "text-slate-900"}`}>
            {title}
          </h2>
          {subtitle ? (
            <p className={`text-xs ${dark ? "text-slate-400" : "text-slate-500"}`}>{subtitle}</p>
          ) : null}
        </div>
        {action}
      </div>
      <ol className="mt-4 flex snap-x items-start gap-4 overflow-x-auto pb-3 pl-1">
        {items.map((item, i) => {
          const stars =
            typeof item.averageStars === "number" && Number.isFinite(item.averageStars)
              ? Math.max(0, Math.min(5, item.averageStars))
              : 0;
          const ratings = Math.max(0, Math.floor(item.ratingCount ?? 0));
          const producer = item.producerName || item.channelTitle?.replace(/\s+Titles$/i, "") || "";
          return (
            <li key={item.id} className="flex shrink-0 snap-start items-end">
              <span
                aria-hidden="true"
                className={`-mr-3 select-none text-[64px] font-black leading-none sm:text-[84px] ${
                  dark ? "text-sky-400/80" : "text-sky-500/90"
                }`}
                style={{ WebkitTextStroke: dark ? "1px rgba(255,255,255,.35)" : "1px #0369a1" }}
              >
                {i + 1}
              </span>
              <Link
                to="/content/$assetId"
                params={{ assetId: item.id }}
                hash="play"
                className={`group relative z-10 w-32 overflow-hidden rounded-2xl border shadow-sm transition focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-400 sm:w-40 ${
                  dark
                    ? "border-white/10 bg-[#0C1738] hover:border-sky-400/60"
                    : "border-slate-200 bg-white hover:border-sky-400"
                }`}
                aria-label={`${i + 1}. ${item.title}${producer ? `, ${producer}` : ""}. Play`}
              >
                <div className="relative aspect-[2/3] w-full bg-slate-100">
                  {item.posterUrl ? (
                    <img
                      src={item.posterUrl}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="grid h-full w-full place-items-center bg-sky-50">
                      <Film size={28} className="text-sky-500" />
                    </div>
                  )}
                  <span className="absolute bottom-2 right-2 grid h-9 w-9 place-items-center rounded-full bg-sky-600 text-white shadow-lg transition group-hover:scale-110">
                    <Play size={16} fill="currentColor" />
                  </span>
                </div>
                <div className="p-2.5">
                  <h3
                    className={`line-clamp-1 text-xs font-bold sm:text-sm ${
                      dark
                        ? "text-white group-hover:text-sky-300"
                        : "text-slate-900 group-hover:text-sky-700"
                    }`}
                  >
                    {item.title}
                  </h3>
                  {producer ? (
                    <p
                      className={`line-clamp-1 text-[11px] ${dark ? "text-slate-400" : "text-slate-600"}`}
                    >
                      {producer}
                    </p>
                  ) : null}
                  <p
                    className={`mt-1 inline-flex items-center gap-1 text-[11px] font-semibold ${
                      dark ? "text-slate-300" : "text-slate-700"
                    }`}
                  >
                    <Star size={12} className="fill-amber-400 text-amber-400" />
                    {ratings > 0
                      ? `${stars.toFixed(1)} · ${ratings.toLocaleString()}`
                      : "No ratings yet"}
                  </p>
                </div>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
