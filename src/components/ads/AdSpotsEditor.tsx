import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Expand,
  Image as ImageIcon,
  Monitor,
  Play,
  Plus,
  Save,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";
import {
  AD_SPOT_PAGES,
  MAX_AD_SPOTS,
  numberSpots,
  spotsAt,
  type AdSpot,
  type AdSpotAt,
  type AdSpotPlatform,
  type NumberedAdSpot,
} from "@/lib/ad-spots";
import type { Campaign } from "./campaign-ui";

type Request = (url: string, init?: RequestInit) => Promise<Record<string, unknown>>;

const PLATFORM_LABEL: Record<AdSpotPlatform, string> = { web: "Website", android: "Android app" };
const AT_LABEL: Record<AdSpotAt, string> = { start: "Start of row", middle: "Middle", end: "End" };
const select = "w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs";

const isVideo = (c: Campaign) =>
  !!c.videoUrl && (c.format === "video" || (c.format === "promo" && c.promoStyle === "video"));

/** Live ads for the preview, newest approvals first (as the website and app show them). */
function previewPool(campaigns: Campaign[], platform: AdSpotPlatform, page: string) {
  const slot =
    platform === "android" ? "app_banner" : page === "home" ? "home_banner" : "web_banner";
  const live = campaigns.filter(
    (c) =>
      c.status === "ACTIVE" &&
      (c.placements.includes(slot) || c.placements.includes("interstitial")) &&
      (c.platforms ?? []).includes(platform),
  );
  const time = (c: Campaign) =>
    Date.parse(String((c as { approvedAt?: string }).approvedAt ?? "")) || 0;
  live.sort((a, b) => time(b) - time(a));
  return { banners: live.filter((c) => !isVideo(c)), videos: live.filter(isVideo) };
}

function share<T>(list: T[], place: number, places: number): T | undefined {
  if (!list.length) return undefined;
  return list[place % Math.max(1, Math.min(places, list.length))] ?? list[0];
}

/**
 * Ad places editor with a full-screen preview. The Zillionaire picks how many places there are
 * and where each one sits (page, gap or row, start/middle/end). Saving updates the website and
 * the Android app within a minute, with no new app build.
 */
export function AdSpotsEditor({
  campaigns,
  request,
  onSaved,
  onError,
}: {
  campaigns: Campaign[];
  request: Request;
  onSaved: (text: string) => void;
  onError: (text: string) => void;
}) {
  const [spots, setSpots] = useState<AdSpot[] | null>(null);
  const [platform, setPlatform] = useState<AdSpotPlatform>("android");
  const [page, setPage] = useState("home");
  const [saving, setSaving] = useState(false);
  const [full, setFull] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    void request("/api/public/v1/zillionaire/ads/placements")
      .then((body) => setSpots((body["spots"] as AdSpot[] | undefined) ?? []))
      .catch((error: Error) => onError(error.message));
  }, [request, onError]);

  const pages = AD_SPOT_PAGES[platform];
  const layout = pages[page] ?? pages["home"]!;
  const mine = useMemo(
    () => (spots ?? []).filter((s) => s.platform === platform),
    [spots, platform],
  );
  const numbered = useMemo(() => numberSpots(spots ?? [], platform), [spots, platform]);

  if (!spots) return <p className="text-sm text-muted-foreground">Loading ad places…</p>;

  const update = (id: string, patch: Partial<AdSpot>) =>
    setSpots(spots.map((s) => (s.id === id ? fix({ ...s, ...patch }) : s)));
  const fix = (s: AdSpot): AdSpot => {
    const l = AD_SPOT_PAGES[s.platform][s.page] ?? AD_SPOT_PAGES[s.platform]["home"]!;
    const kind = s.kind === "video" && l.rows.length ? "video" : "banner";
    const max = (kind === "video" ? l.rows.length : l.gaps.length) - 1;
    return { ...s, kind, position: Math.min(Math.max(0, s.position), Math.max(0, max)) };
  };
  const add = (kind: "banner" | "video" = "banner") => {
    if (spots.length >= MAX_AD_SPOTS) return;
    const usable = kind === "video" && !layout.rows.length ? "banner" : kind;
    const id = `${platform}-${page}-${usable}-${Date.now().toString(36)}`;
    setSpots([
      ...spots,
      { id, platform, page, kind: usable, position: 0, at: "start", enabled: true },
    ]);
    setSelected(id);
  };
  const remove = (id: string) => setSpots(spots.filter((s) => s.id !== id));
  const setCount = (count: number) => {
    const target = Math.max(0, Math.min(MAX_AD_SPOTS - (spots.length - mine.length), count));
    if (target > mine.length) {
      const extra: AdSpot[] = [];
      for (let i = mine.length; i < target; i++) {
        const gaps = layout.gaps.length;
        extra.push({
          id: `${platform}-${page}-banner-${Date.now().toString(36)}-${i}`,
          platform,
          page,
          kind: "banner",
          position: i % gaps,
          at: "start",
          enabled: true,
        });
      }
      setSpots([...spots, ...extra]);
    } else if (target < mine.length) {
      const drop = new Set(mine.slice(target).map((s) => s.id));
      setSpots(spots.filter((s) => !drop.has(s.id)));
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const body = await request("/api/public/v1/zillionaire/ads/placements", {
        method: "PUT",
        body: JSON.stringify({ spots }),
      });
      setSpots((body["spots"] as AdSpot[] | undefined) ?? spots);
      onSaved("Ad places saved. The website and the app show them within a minute.");
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const pageSpots = numbered.filter((s) => s.page === page);
  const preview = (
    <PagePreview
      platform={platform}
      page={page}
      spots={pageSpots}
      pool={previewPool(campaigns, platform, page)}
      selected={selected}
      onSelect={setSelected}
      large={full}
    />
  );

  return (
    <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">Ad places</h2>
          <p className="text-sm text-muted-foreground">
            Choose how many ad places there are and where each one sits. Every place shows its own
            share of the approved ads; newly approved ads come first.
          </p>
        </div>
        <div className="flex gap-2">
          {(["android", "web"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                setPlatform(value);
                setPage("home");
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold ${platform === value ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
            >
              {value === "android" ? <Smartphone size={14} /> : <Monitor size={14} />}
              {PLATFORM_LABEL[value]}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3">
            <span className="text-sm font-semibold">
              Places on the {PLATFORM_LABEL[platform].toLowerCase()}:
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="One place fewer"
                onClick={() => setCount(mine.length - 1)}
                className="grid h-8 w-8 place-items-center rounded-lg border border-border"
              >
                <ArrowDown size={14} />
              </button>
              <input
                type="number"
                min={0}
                max={MAX_AD_SPOTS}
                value={mine.length}
                onChange={(e) => setCount(Number(e.target.value) || 0)}
                className="w-16 rounded-lg border border-border bg-background px-2 py-1.5 text-center text-sm font-bold"
                aria-label="Number of ad places"
              />
              <button
                type="button"
                aria-label="One more place"
                onClick={() => setCount(mine.length + 1)}
                className="grid h-8 w-8 place-items-center rounded-lg border border-border"
              >
                <ArrowUp size={14} />
              </button>
            </div>
            <span className="text-xs text-muted-foreground">
              Up to {MAX_AD_SPOTS} places in total. New places start on the page picked below.
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {Object.entries(pages).map(([key, value]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPage(key)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${page === key ? "border-primary bg-primary/10 text-primary" : "border-border"}`}
              >
                {value.label} ({mine.filter((s) => s.page === key).length})
              </button>
            ))}
          </div>

          <div className="space-y-2">
            {mine.length === 0 && (
              <p className="rounded-xl border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
                No ad places on the {PLATFORM_LABEL[platform].toLowerCase()} yet.
              </p>
            )}
            {mine.map((spot, i) => {
              const l = pages[spot.page] ?? layout;
              const number = numbered.find((n) => n.id === spot.id);
              return (
                <div
                  key={spot.id}
                  onClick={() => {
                    setSelected(spot.id);
                    setPage(spot.page);
                  }}
                  className={`grid grid-cols-2 gap-2 rounded-xl border p-3 sm:grid-cols-[2rem_1fr_1fr_1.5fr_1fr_auto] sm:items-center ${selected === spot.id ? "border-primary ring-2 ring-primary/30" : "border-border"} ${spot.enabled ? "" : "opacity-60"}`}
                >
                  <span className="text-sm font-black text-muted-foreground">{i + 1}</span>
                  <select
                    className={select}
                    value={spot.page}
                    onChange={(e) => update(spot.id, { page: e.target.value, position: 0 })}
                    aria-label="Page"
                  >
                    {Object.entries(pages).map(([key, value]) => (
                      <option key={key} value={key}>
                        {value.label}
                      </option>
                    ))}
                  </select>
                  <select
                    className={select}
                    value={spot.kind}
                    onChange={(e) =>
                      update(spot.id, { kind: e.target.value as AdSpot["kind"], position: 0 })
                    }
                    aria-label="Type"
                  >
                    <option value="banner">Wide banner</option>
                    <option value="video" disabled={!l.rows.length}>
                      Video ad card
                    </option>
                  </select>
                  <select
                    className={select}
                    value={spot.position}
                    onChange={(e) => update(spot.id, { position: Number(e.target.value) })}
                    aria-label="Where"
                  >
                    {(spot.kind === "video" ? l.rows : l.gaps).map((label, n) => (
                      <option key={label} value={n}>
                        {spot.kind === "video" ? `In row: ${label}` : label}
                      </option>
                    ))}
                  </select>
                  {spot.kind === "video" ? (
                    <select
                      className={select}
                      value={spot.at}
                      onChange={(e) => update(spot.id, { at: e.target.value as AdSpotAt })}
                      aria-label="Place in the row"
                    >
                      {(["start", "middle", "end"] as const).map((at) => (
                        <option key={at} value={at}>
                          {AT_LABEL[at]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">
                      {number ? `Banner place ${number.place + 1} of ${number.places}` : "Off"}
                    </span>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <label className="flex items-center gap-1 text-xs">
                      <input
                        type="checkbox"
                        checked={spot.enabled}
                        onChange={(e) => update(spot.id, { enabled: e.target.checked })}
                      />
                      On
                    </label>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        remove(spot.id);
                      }}
                      aria-label="Remove this place"
                      className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => add("banner")}
              disabled={spots.length >= MAX_AD_SPOTS}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold disabled:opacity-50"
            >
              <Plus size={16} /> Add banner place on {layout.label}
            </button>
            <button
              type="button"
              onClick={() => add("video")}
              disabled={spots.length >= MAX_AD_SPOTS || !layout.rows.length}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold disabled:opacity-50"
            >
              <Plus size={16} /> Add video card place on {layout.label}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void save()}
              className="ml-auto inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground disabled:opacity-50"
            >
              <Save size={16} /> {saving ? "Saving…" : "Save ad places"}
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Preview — {PLATFORM_LABEL[platform]} · {layout.label}
            </p>
            <button
              type="button"
              onClick={() => setFull(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-bold"
            >
              <Expand size={14} /> Full-screen preview
            </button>
          </div>
          {!full && preview}
        </div>
      </div>

      {full && (
        <div className="fixed inset-0 z-[100] flex flex-col bg-background">
          <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
            <p className="mr-auto text-sm font-bold">
              Full-screen preview — {PLATFORM_LABEL[platform]} · {layout.label}
            </p>
            {Object.entries(pages).map(([key, value]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPage(key)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${page === key ? "border-primary bg-primary/10 text-primary" : "border-border"}`}
              >
                {value.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => add("banner")}
              className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-bold"
            >
              <Plus size={14} /> Banner
            </button>
            <button
              type="button"
              onClick={() => add("video")}
              disabled={!layout.rows.length}
              className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-bold disabled:opacity-50"
            >
              <Plus size={14} /> Video card
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void save()}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-50"
            >
              <Save size={14} /> {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              onClick={() => setFull(false)}
              aria-label="Close preview"
              className="grid h-8 w-8 place-items-center rounded-lg border border-border"
            >
              <X size={16} />
            </button>
          </div>
          <div className="flex-1 overflow-auto p-4">
            {preview}
            {selected && mine.some((s) => s.id === selected) && (
              <MoveBar
                spot={mine.find((s) => s.id === selected)!}
                onMove={(patch) => update(selected, patch)}
                onRemove={() => {
                  remove(selected);
                  setSelected(null);
                }}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** Moves the picked place up or down the page from inside the full-screen preview. */
function MoveBar({
  spot,
  onMove,
  onRemove,
}: {
  spot: AdSpot;
  onMove: (patch: Partial<AdSpot>) => void;
  onRemove: () => void;
}) {
  const l = AD_SPOT_PAGES[spot.platform][spot.page]!;
  const max = (spot.kind === "video" ? l.rows.length : l.gaps.length) - 1;
  const label = (spot.kind === "video" ? l.rows : l.gaps)[spot.position] ?? "";
  return (
    <div className="sticky bottom-0 mx-auto mt-4 flex max-w-xl flex-wrap items-center gap-2 rounded-2xl border border-border bg-card p-3 shadow-lg">
      <span className="mr-auto text-xs font-semibold">
        {spot.kind === "video" ? "Video card" : "Banner"}: {label}
        {spot.kind === "video" ? ` · ${AT_LABEL[spot.at]}` : ""}
      </span>
      <button
        type="button"
        disabled={spot.position <= 0}
        onClick={() => onMove({ position: spot.position - 1 })}
        className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs font-bold disabled:opacity-40"
      >
        <ArrowUp size={13} /> Up
      </button>
      <button
        type="button"
        disabled={spot.position >= max}
        onClick={() => onMove({ position: spot.position + 1 })}
        className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs font-bold disabled:opacity-40"
      >
        <ArrowDown size={13} /> Down
      </button>
      {spot.kind === "video" &&
        (["start", "middle", "end"] as const).map((at) => (
          <button
            key={at}
            type="button"
            onClick={() => onMove({ at })}
            className={`rounded-lg border px-2 py-1 text-xs font-bold ${spot.at === at ? "border-primary bg-primary/10 text-primary" : "border-border"}`}
          >
            {AT_LABEL[at]}
          </button>
        ))}
      <button
        type="button"
        onClick={onRemove}
        className="rounded-lg border border-rose-200 px-2 py-1 text-xs font-bold text-rose-600"
      >
        Remove
      </button>
    </div>
  );
}

/** The page drawn top to bottom with every ad place where viewers will see it. */
function PagePreview({
  platform,
  page,
  spots,
  pool,
  selected,
  onSelect,
  large,
}: {
  platform: AdSpotPlatform;
  page: string;
  spots: NumberedAdSpot[];
  pool: { banners: Campaign[]; videos: Campaign[] };
  selected: string | null;
  onSelect: (id: string) => void;
  large: boolean;
}) {
  const layout = AD_SPOT_PAGES[platform][page]!;
  const gaps = layout.gaps.map((_, i) => i);
  const rows = layout.rows.map((_, i) => i);
  const banners = spots.filter((s) => s.kind === "banner");
  const videos = spots.filter((s) => s.kind === "video");
  const ring = (id: string) => (selected === id ? "ring-4 ring-amber-400" : "");

  const bannerView = (s: NumberedAdSpot) => {
    const ad = share(pool.banners, s.place, s.places);
    return (
      <button
        key={s.id}
        type="button"
        onClick={() => onSelect(s.id)}
        className={`relative block w-full overflow-hidden rounded-xl border-2 border-cyan-400 bg-black text-left ${ring(s.id)}`}
      >
        {ad?.creativeUrl ? (
          <img src={ad.creativeUrl} alt="" className="block h-auto w-full" />
        ) : (
          <div className="grid aspect-[4/1] w-full place-items-center bg-gradient-to-r from-blue-700 to-indigo-700 text-xs font-bold text-white">
            <span className="flex items-center gap-1">
              <ImageIcon size={14} /> Banner place {s.place + 1} — full width, whole picture
            </span>
          </div>
        )}
        <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white">
          Banner {s.place + 1}
          {ad ? ` · ${ad.title}` : ""}
        </span>
        {!s.enabled && <span className="absolute inset-0 bg-white/60" />}
      </button>
    );
  };

  const videoView = (s: NumberedAdSpot) => {
    const ad = share(pool.videos, s.place, s.places);
    return (
      <button
        key={s.id}
        type="button"
        onClick={() => onSelect(s.id)}
        className={`relative shrink-0 overflow-hidden rounded-xl border-2 border-cyan-400 bg-black ${large ? "w-40" : "w-24"} ${ring(s.id)}`}
      >
        <div className="relative aspect-[2/3] w-full">
          {ad?.creativeUrl ? (
            <img src={ad.creativeUrl} alt="" className="h-full w-full object-contain" />
          ) : null}
          <span className="absolute inset-0 grid place-items-center">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-white/90 text-black">
              <Play size={14} fill="currentColor" />
            </span>
          </span>
        </div>
        <span className="block truncate bg-white px-1 py-0.5 text-[9px] font-bold text-slate-900">
          Video {s.place + 1}
          {ad ? ` · ${ad.title}` : ""}
        </span>
      </button>
    );
  };

  const titleCard = (key: string) => (
    <div
      key={key}
      className={`shrink-0 rounded-xl bg-muted ${large ? "h-48 w-32" : "h-28 w-20"}`}
      aria-hidden
    />
  );

  const rowView = (row: number) => {
    const here = spotsAt(videos, row, rows);
    const at = (a: AdSpotAt) => here.filter((s) => s.at === a).map(videoView);
    return (
      <div key={`r${row}`} className="space-y-1">
        <p className="text-[11px] font-bold">{layout.rows[row]}</p>
        <div className="flex items-start gap-2 overflow-x-auto pb-1">
          {at("start")}
          {titleCard("a")}
          {titleCard("b")}
          {at("middle")}
          {titleCard("c")}
          {titleCard("d")}
          {at("end")}
        </div>
      </div>
    );
  };

  const body = (
    <div className="space-y-3">
      {layout.sequence.map((token, i) => {
        if (/^g\d+$/.test(token)) {
          const gap = Number(token.slice(1));
          const here = spotsAt(banners, gap, gaps);
          return here.length ? (
            <div key={i} className="space-y-2">
              {here.map(bannerView)}
            </div>
          ) : (
            <div key={i} className="h-1 rounded bg-transparent" title={layout.gaps[gap]} />
          );
        }
        if (/^r\d+$/.test(token)) return rowView(Number(token.slice(1)));
        return (
          <div
            key={i}
            className="rounded-xl border border-dashed border-border bg-muted/50 p-3 text-center text-[11px] text-muted-foreground"
          >
            {token}
          </div>
        );
      })}
    </div>
  );

  if (platform === "android") {
    return (
      <div
        className={`mx-auto overflow-hidden rounded-[2.2rem] border-[6px] border-foreground/80 bg-background p-3 shadow-xl ${large ? "w-[430px]" : "w-[340px]"}`}
      >
        <div className="mx-auto mb-2 h-1.5 w-16 rounded-full bg-foreground/30" />
        <div className={`${large ? "max-h-[78vh]" : "max-h-[640px]"} overflow-y-auto`}>{body}</div>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-background shadow-xl">
      <div className="flex items-center gap-1.5 border-b border-border bg-muted/60 px-3 py-2">
        <span className="h-2.5 w-2.5 rounded-full bg-rose-400" />
        <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
        <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
        <span className="ml-2 truncate text-[11px] text-muted-foreground">
          tv.bqsqwad.com/{page === "home" ? "" : page.replace("_", "-")}
        </span>
      </div>
      <div className={`${large ? "max-h-[80vh]" : "max-h-[640px]"} overflow-y-auto p-4`}>
        {body}
      </div>
    </div>
  );
}
