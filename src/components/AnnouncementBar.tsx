import { useEffect, useState } from "react";
import { X } from "lucide-react";

type Item = {
  id: string;
  title: string;
  message: string;
  targetAudience: "all" | "viewers" | "producers" | "providers";
  bannerType: "info" | "warning" | "promotion";
  ctaText: string | null;
  ctaLink: string | null;
  updatedAt: string | null;
};

const STYLE: Record<Item["bannerType"], string> = {
  info: "bg-cyan-950/90 text-cyan-50 border-cyan-500/30",
  warning: "bg-amber-950/90 text-amber-50 border-amber-500/40",
  promotion: "bg-fuchsia-950/90 text-fuchsia-50 border-fuchsia-500/30",
};

/** Which audiences see banners on this part of the site. */
function audiencesFor(pathname: string): Item["targetAudience"][] | null {
  if (pathname.startsWith("/zillionaire") || pathname.startsWith("/admin")) return null;
  if (pathname.startsWith("/producer")) return ["all", "producers"];
  if (pathname.startsWith("/provider")) return ["all", "providers"];
  return ["all", "viewers"];
}

const dismissKey = (item: Item) => `bq-ann-dismissed:${item.id}:${item.updatedAt ?? ""}`;

/** Owner announcements from Zillionaire → Announcements; each can be closed. */
export function AnnouncementBar({ pathname }: { pathname: string }) {
  const [items, setItems] = useState<Item[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  useEffect(() => {
    let active = true;
    fetch("/api/public/v1/announcements")
      .then((r) => (r.ok ? r.json() : { announcements: [] }))
      .then((data: { announcements?: Item[] }) => {
        if (!active) return;
        const list = data.announcements ?? [];
        setItems(list);
        setHidden(
          new Set(list.filter((i) => localStorage.getItem(dismissKey(i)) === "1").map((i) => i.id)),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const audiences = audiencesFor(pathname);
  if (!audiences) return null;
  const shown = items.filter((i) => audiences.includes(i.targetAudience) && !hidden.has(i.id));
  if (shown.length === 0) return null;
  return (
    <div className="relative z-40 space-y-px" role="region" aria-label="Announcements">
      {shown.slice(0, 2).map((item) => (
        <div
          key={item.id}
          className={`flex items-start gap-3 border-b px-4 py-2 text-sm ${STYLE[item.bannerType]}`}
        >
          <div className="min-w-0 flex-1">
            <span className="font-semibold">{item.title}</span>{" "}
            <span className="opacity-90">{item.message}</span>
            {item.ctaLink && item.ctaText ? (
              <a
                href={item.ctaLink}
                className="ml-2 font-semibold underline underline-offset-2"
                {...(item.ctaLink.startsWith("http")
                  ? { target: "_blank", rel: "noreferrer" }
                  : {})}
              >
                {item.ctaText}
              </a>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Close announcement"
            className="shrink-0 rounded p-1 opacity-80 hover:opacity-100"
            onClick={() => {
              localStorage.setItem(dismissKey(item), "1");
              setHidden((prev) => new Set(prev).add(item.id));
            }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
