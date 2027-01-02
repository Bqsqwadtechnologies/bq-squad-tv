import { formatMajorPerMinute } from "@/lib/format-money";
import { fetchContinueWatching } from "@/lib/viewer-sync-client";
import { useEffect, useState } from "react";
import { AdGap, RowVideoAds, useAdSpots } from "@/components/ads/AdSpots";
import type { NumberedAdSpot } from "@/lib/ad-spots";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { BrandLogo } from "@/components/BrandLogo";
import { ViewerBottomNav } from "@/components/ViewerBottomNav";
import { ProfileAccountHub } from "@/components/ProfileAccountHub";
import {
  Bell,
  Clapperboard,
  Clock,
  Film,
  Play,
  Search,
  Smile,
  Sparkles,
  Tv2,
  Wallet,
} from "lucide-react";
import { restoreWebSession, getWebAuthHeaders } from "@/lib/firebase-web-auth";
import { WatchNowBadge } from "@/components/WatchNowBadge";
import { TitleStats } from "@/components/TitleStats";
import { SpotlightCard, type SpotlightItem } from "@/components/discovery/SpotlightCard";
import { NumberedRail, type NumberedItem } from "@/components/discovery/NumberedRail";

export const Route = createFileRoute("/")({
  component: HomePage,
  head: () => ({
    meta: [
      { title: "BQ SQWAD TV — Watch. Stream. Enjoy." },
      {
        name: "description",
        content: "Discover movies, series and family entertainment on BQ SQWAD TV.",
      },
      { property: "og:title", content: "BQ SQWAD TV — Watch. Stream. Enjoy." },
      {
        property: "og:description",
        content: "Premium entertainment without limits on BQ SQWAD TV.",
      },
      { property: "og:image", content: "/brand/og-image.png" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
});

type ContentItem = {
  id: string;
  title: string;
  category: string;
  posterUrl: string | null;
  channelId?: string;
  pricePerMinute?: string;
  priceCurrency?: string;
  rank?: number;
  duration?: string;
  progressPercent?: number;
  targetType?: string;
  viewsCount?: number;
  likesCount?: number;
  averageStars?: number;
  ratingCount?: number;
};

type HomeSnapshot = {
  currencySymbol: string;
  balanceText: string | null;
  watchTimeHours: string;
  trendingItems: ContentItem[];
  forYouItems: ContentItem[];
  newItems: ContentItem[];
  categoryRails: Array<{ category: string; items: ContentItem[] }>;
  spotlightItems: SpotlightItem[];
  topRatedItems: NumberedItem[];
  topRatedMinRatings: number;
  /** Home rows the Zillionaire switched on (Zillionaire → Trending & Rails); null = all. */
  enabledRails: string[] | null;
  recentActivities: Array<{ id: string; title: string; timestamp: string; points: string }>;
};

// Kept for the whole visit so going back to Home shows the rails instantly instead of
// blanking and loading everything again. Fresh data still loads quietly in the background.
let homeSnapshot: HomeSnapshot | null = null;
const HOME_SNAPSHOT_KEY = "bq_home_snapshot_v2";
function readHomeSnapshot(): HomeSnapshot | null {
  if (homeSnapshot) return homeSnapshot;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(HOME_SNAPSHOT_KEY);
    if (raw) homeSnapshot = JSON.parse(raw) as HomeSnapshot;
  } catch {
    homeSnapshot = null;
  }
  return homeSnapshot;
}
function saveHomeSnapshot(patch: Partial<HomeSnapshot>) {
  homeSnapshot = {
    currencySymbol: "₦",
    balanceText: null,
    watchTimeHours: "0.0",
    trendingItems: [],
    forYouItems: [],
    newItems: [],
    categoryRails: [],
    spotlightItems: [],
    topRatedItems: [],
    topRatedMinRatings: 10,
    enabledRails: null,
    recentActivities: [],
    ...homeSnapshot,
    ...patch,
  };
  try {
    window.sessionStorage.setItem(HOME_SNAPSHOT_KEY, JSON.stringify(homeSnapshot));
  } catch {
    // storage full or blocked; the in-memory copy still works
  }
}

const quickTiles = [
  { label: "Movies", icon: Film, href: "/movies" },
  { label: "Series", icon: Clapperboard, href: "/series" },
  { label: "Library", icon: Tv2, href: "/library" },
  { label: "Kids", icon: Smile, href: "/movies?genre=Kids" },
];

function HomePage() {
  const navigate = useNavigate();
  const [cached] = useState(() => readHomeSnapshot());
  const [catalogState, setCatalogState] = useState<"loading" | "ready" | "error">(
    cached ? "ready" : "loading",
  );
  const [currencySymbol, setCurrencySymbol] = useState(cached?.currencySymbol ?? "₦");
  const [balanceText, setBalanceText] = useState<string | null>(cached?.balanceText ?? null);
  // null while checking; false shows signed-out visitors a sign-in prompt instead of empty
  // watch-time, wallet and activity cards.
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [watchTimeHours, setWatchTimeHours] = useState(cached?.watchTimeHours ?? "0.0");

  // Content items loaded from catalog or real continue-watching storage
  const [continueWatchingItems, setContinueWatchingItems] = useState<ContentItem[]>([]);
  const [trendingItems, setTrendingItems] = useState<ContentItem[]>(cached?.trendingItems ?? []);
  const [forYouItems, setForYouItems] = useState<ContentItem[]>(cached?.forYouItems ?? []);
  const [newItems, setNewItems] = useState<ContentItem[]>(cached?.newItems ?? []);
  const [categoryRails, setCategoryRails] = useState<
    Array<{ category: string; items: ContentItem[] }>
  >(cached?.categoryRails ?? []);
  const [spotlightItems, setSpotlightItems] = useState<SpotlightItem[]>(
    cached?.spotlightItems ?? [],
  );
  const [topRatedItems, setTopRatedItems] = useState<NumberedItem[]>(cached?.topRatedItems ?? []);
  const [topRatedMinRatings, setTopRatedMinRatings] = useState(cached?.topRatedMinRatings ?? 10);
  const [enabledRails, setEnabledRails] = useState<string[] | null>(cached?.enabledRails ?? null);
  const railOn = (id: string) => enabledRails === null || enabledRails.includes(id);
  const applyDiscovery = (data: Record<string, unknown>) => {
    const patch: Partial<HomeSnapshot> = {};
    if (Array.isArray(data["spotlight"])) {
      patch.spotlightItems = data["spotlight"] as SpotlightItem[];
      setSpotlightItems(patch.spotlightItems);
    }
    if (Array.isArray(data["topRated"])) {
      patch.topRatedItems = data["topRated"] as NumberedItem[];
      setTopRatedItems(patch.topRatedItems);
    }
    if (typeof data["topRatedMinRatings"] === "number") {
      patch.topRatedMinRatings = data["topRatedMinRatings"];
      setTopRatedMinRatings(patch.topRatedMinRatings);
    }
    if (Array.isArray(data["rails"])) {
      patch.enabledRails = (data["rails"] as Array<{ id?: unknown }>)
        .map((rail) => (typeof rail.id === "string" ? rail.id : ""))
        .filter(Boolean);
      setEnabledRails(patch.enabledRails);
    }
    saveHomeSnapshot(patch);
  };
  const [recentActivities, setRecentActivities] = useState<
    Array<{ id: string; title: string; timestamp: string; points: string }>
  >(cached?.recentActivities ?? []);

  useEffect(() => {
    let active = true;
    async function loadCatalog() {
      try {
        // Returning to Home keeps the last rails on screen while fresh ones load.
        if (!readHomeSnapshot()) setCatalogState("loading");

        // Load saved library / continue watching from localStorage
        try {
          const stored = localStorage.getItem("bq_viewer_library");
          if (stored) {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed)) {
              setContinueWatchingItems(
                parsed
                  .filter((p: any) => (p.progressPercent ?? 0) > 0)
                  .map((p: any) => ({
                    id: p.id,
                    title: p.title,
                    category: p.genre || "Media",
                    posterUrl: p.posterUrl,
                    channelId: p.channelId,
                    progressPercent: p.progressPercent,
                    duration: p.duration,
                  })),
              );
            }
          }
        } catch {}

        // Continue Watching from the account, so titles started on the app show here too.
        void fetchContinueWatching().then((remote) => {
          if (!active || remote.length === 0) return;
          setContinueWatchingItems((localItems) => {
            const remoteIds = new Set(remote.map((r) => r.titleId));
            return [
              ...remote.map((r) => ({
                id: r.titleId,
                title: r.title,
                category: "Continue watching",
                posterUrl: r.posterUrl || "/brand/og-image.png",
                progressPercent: r.progressPercent,
              })),
              ...localItems.filter((item) => !remoteIds.has(item.id)),
            ];
          });
        });

        // Start the catalog request straight away, alongside config and wallet, instead of
        // waiting for them one after another.
        const catalogRequest = (async () => {
          const catalogToken = await restoreWebSession();
          return fetch("/api/public/v1/catalog/home", {
            headers: catalogToken ? await getWebAuthHeaders(catalogToken) : {},
            cache: "no-store",
          });
        })();
        // Avoid an unhandled rejection if an earlier step fails before this is awaited.
        catalogRequest.catch(() => undefined);
        const configToken = await restoreWebSession();
        const configRes = await fetch("/api/public/v1/config/client", {
          headers: configToken ? await getWebAuthHeaders(configToken) : {},
          cache: "no-store",
        });
        if (configRes.ok) {
          const cfg = (await configRes.json()) as { currencySymbol?: string };
          if (active && cfg.currencySymbol) {
            setCurrencySymbol(cfg.currencySymbol);
            saveHomeSnapshot({ currencySymbol: cfg.currencySymbol });
          }
        }

        // Authenticated user metrics
        try {
          const session = await restoreWebSession();
          if (active) setSignedIn(!!session);
          if (session) {
            const headers = await getWebAuthHeaders(session);
            const [walletRes, historyRes] = await Promise.all([
              fetch("/api/public/v1/wallet", { headers, cache: "no-store" }),
              fetch("/api/public/v1/wallet/watch-history?limit=10", { headers, cache: "no-store" }),
            ]);

            if (active && walletRes.ok) {
              const wData = (await walletRes.json()) as {
                formattedBalance?: string;
                currencySymbol?: string;
              };
              // The server formats the balance in the wallet's own currency (₦, $, …).
              if (typeof wData.formattedBalance === "string") {
                setBalanceText(wData.formattedBalance);
                saveHomeSnapshot({ balanceText: wData.formattedBalance });
              }
              if (wData.currencySymbol) {
                setCurrencySymbol(wData.currencySymbol);
                saveHomeSnapshot({ currencySymbol: wData.currencySymbol });
              }
            }

            if (active && historyRes.ok) {
              const hData = await historyRes.json();
              if (Array.isArray(hData.items) && hData.items.length > 0) {
                const totalSeconds = hData.items.reduce(
                  (acc: number, item: any) => acc + (item.durationSeconds || 0),
                  0,
                );
                const hours = (totalSeconds / 3600).toFixed(1);
                setWatchTimeHours(hours);
                const activities = hData.items.slice(0, 5).map((item: any) => ({
                  id: item.id,
                  title: item.description || "Viewing session",
                  timestamp: item.createdAt
                    ? new Date(item.createdAt).toLocaleDateString()
                    : "Recent",
                  points: item.formattedAmount || `-${item.amountMinor / 100}`,
                }));
                setRecentActivities(activities);
                saveHomeSnapshot({ watchTimeHours: hours, recentActivities: activities });
              }
            }
          }
        } catch {}

        const res = await catalogRequest;
        if (res.ok) {
          const data = await res.json();
          if (active && data) {
            const trending = Array.isArray(data.trending) ? data.trending : [];
            const fresh = Array.isArray(data.newArrivals) ? data.newArrivals : [];
            const rails = Array.isArray(data.categoryRails) ? data.categoryRails : [];
            setTrendingItems(trending);
            if (Array.isArray(data.featuredContent)) {
              setForYouItems(data.featuredContent);
            }
            setNewItems(fresh);
            setCategoryRails(rails);
            applyDiscovery(data);
            saveHomeSnapshot({
              trendingItems: trending,
              newItems: fresh,
              categoryRails: rails,
              ...(Array.isArray(data.featuredContent) ? { forYouItems: data.featuredContent } : {}),
            });
          }
        }
        if (active) setCatalogState("ready");
      } catch {
        if (active) setCatalogState("ready");
      }
    }
    void loadCatalog();
    return () => {
      active = false;
    };
  }, []);

  // Titles go live when processing finishes or their scheduled time arrives; refresh the
  // rails quietly so they appear without a reload. Viewers never see processing progress.
  // Checks at most every 5 minutes, only while the tab is visible, and once when the viewer
  // comes back to a tab that has been hidden for over 5 minutes.
  useEffect(() => {
    const REFRESH_EVERY_MS = 5 * 60_000;
    let lastRefreshAt = Date.now();
    const refreshRails = async () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastRefreshAt < REFRESH_EVERY_MS) return;
      lastRefreshAt = Date.now();
      try {
        const token = await restoreWebSession();
        const res = await fetch("/api/public/v1/catalog/home", {
          headers: token ? await getWebAuthHeaders(token) : {},
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.newArrivals)) setNewItems(data.newArrivals);
        if (Array.isArray(data.categoryRails)) setCategoryRails(data.categoryRails);
        if (Array.isArray(data.featuredContent)) setForYouItems(data.featuredContent);
        applyDiscovery(data);
      } catch {
        // keep the current rails
      }
    };
    const timer = window.setInterval(refreshRails, 60_000);
    document.addEventListener("visibilitychange", refreshRails);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshRails);
    };
  }, []);

  // Ad places come from the Zillionaire's layout (see src/lib/ad-spots.ts): wide banners in the
  // gaps between sections and auto-playing video ad cards inside rows of titles.
  const adSpots = useAdSpots("home_banner", "home");
  const shownCategories = Math.min(3, categoryRails.length);
  const gaps = [
    0,
    1,
    2,
    3,
    ...(railOn("new_releases") && newItems.length > 0 ? [4] : []),
    ...Array.from({ length: shownCategories }, (_, i) => 5 + i),
    ...(categoryRails.length > 3 ? [8] : []),
    9,
    10,
    11,
  ];
  const rows = [
    ...(railOn("new_releases") && newItems.length > 0 ? [0] : []),
    ...Array.from({ length: shownCategories }, (_, i) => 1 + i),
    ...(railOn("trending") && trendingItems.length > 0 ? [4] : []),
    ...(forYouItems.length > 0 ? [5] : []),
  ];
  const gap = (n: number, className = "mt-10") => (
    <AdGap slot="home_banner" spots={adSpots} gap={n} present={gaps} className={className} />
  );
  const rowAds = (row: number, at: "start" | "middle" | "end") => (
    <RowVideoAds slot="home_banner" spots={adSpots} row={row} present={rows} at={at} fill />
  );

  return (
    <div className="legacy-light-surface min-h-screen bg-[#F8FAFC] text-slate-900 pb-24 md:pb-16">
      {/* Top Header Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-7xl items-center justify-between px-4 py-3 sm:px-8">
          <div className="flex items-center gap-8">
            <Link to="/" aria-label="BQ SQWAD TV home" className="flex items-center">
              <BrandLogo variant="horizontal" className="h-8 w-auto sm:h-9" />
            </Link>
            <nav className="hidden items-center gap-6 text-sm font-semibold text-slate-600 md:flex">
              <Link to="/" className="text-blue-600 font-bold transition">
                Home
              </Link>
              <Link to="/movies" className="transition hover:text-blue-600">
                Movies
              </Link>
              <Link to="/series" className="transition hover:text-blue-600">
                Series
              </Link>
              <Link to="/library" className="transition hover:text-blue-600">
                Library
              </Link>
              <Link to="/downloads" className="transition hover:text-blue-600">
                Downloads
              </Link>
              <Link to="/settings" className="transition hover:text-blue-600">
                Settings
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <Link
              to="/search"
              aria-label="Search content"
              className="grid h-10 w-10 place-items-center rounded-full bg-slate-100 text-slate-700 transition hover:bg-slate-200 hover:text-blue-600"
            >
              <Search size={18} />
            </Link>
            <Link
              to="/notifications"
              aria-label="Notifications"
              className="relative grid h-10 w-10 place-items-center rounded-full bg-slate-100 text-slate-700 transition hover:bg-slate-200 hover:text-blue-600"
            >
              <Bell size={18} />
            </Link>
            <ProfileAccountHub />
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="relative z-10 mx-auto max-w-7xl px-4 pt-6 sm:px-8">
        {/* The BQ SQWAD TV welcome banner always comes first. */}
        <section className="keep-dark relative overflow-hidden rounded-3xl border border-blue-200/50 bg-gradient-to-r from-blue-700 via-indigo-700 to-slate-900 p-6 sm:p-9 text-white shadow-lg">
          <div className="relative z-10 max-w-xl">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-white/20 text-white">
                <Sparkles size={16} />
              </span>
              <span className="text-xs font-bold uppercase tracking-wider text-white">
                Welcome to BQ SQWAD TV
              </span>
            </div>
            <h1 className="mt-3 text-2xl font-black uppercase tracking-tight sm:text-4xl text-white">
              PREMIUM ENTERTAINMENT ON BQ SQWAD TV
            </h1>
            <p className="mt-2 text-sm text-white/90 sm:text-base leading-relaxed">
              Watch as you go. Blockbuster movies, binge-worthy series and exclusive premieres — pay
              only for what you watch and earn rewards every time you press play.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link
                to="/movies"
                className="inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3 text-sm font-bold text-blue-700 shadow-md transition hover:bg-blue-50 active:scale-95"
              >
                <Play size={16} fill="currentColor" /> Start Watching
              </Link>
            </div>
          </div>

          {/* Decorative artwork background */}
          <div className="pointer-events-none absolute -bottom-10 right-0 h-64 w-64 opacity-25">
            <div className="h-full w-full rounded-full bg-gradient-to-br from-cyan-400 to-indigo-400 blur-3xl" />
          </div>
        </section>

        {/* Spotlight: promoted titles first, then the highest rated (PLAN.md §6a). */}
        {railOn("hero_banner") && spotlightItems.length > 0 ? (
          <div className="mt-6">
            <SpotlightCard items={spotlightItems} />
          </div>
        ) : null}

        {/* Ads never come first: the top ad place sits under the two banners. */}
        {gap(0, "mt-6")}

        {/* Top Rated: numbered, real star ratings, newer titles favoured (PLAN.md §6b). */}
        {railOn("top_rated") ? (
          <NumberedRail
            title="Top Rated"
            subtitle={`Ranked by viewer star ratings, newer titles first. Titles need ${topRatedMinRatings} or more ratings.`}
            items={topRatedItems}
            className="mt-8"
          />
        ) : null}

        {gap(1, "mt-6")}

        {/* KPI Cards */}
        {signedIn === false ? (
          <section className="mt-6 flex items-center justify-between gap-4 rounded-2xl border border-blue-100 bg-white p-4 shadow-sm sm:p-5">
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 sm:text-base">
                Free titles play without an account
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Sign in to watch paid titles, keep your wallet and track your watch time.
              </p>
            </div>
            <a
              href="/account?next=%2F"
              className="shrink-0 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-blue-700"
            >
              Sign in
            </a>
          </section>
        ) : (
          <section
            className="mt-6 grid grid-cols-2 gap-3 sm:gap-5"
            aria-label="Viewer Overview Metrics"
          >
            {/* Watch Time */}
            <Link
              to="/history"
              className="group relative overflow-hidden rounded-2xl border border-blue-100 bg-white p-4 sm:p-5 shadow-sm transition hover:border-blue-300 hover:shadow-md"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 sm:text-sm">
                  Watch Time
                </span>
                <div className="grid h-9 w-9 place-items-center rounded-xl bg-blue-50 text-blue-600">
                  <Play size={18} fill="currentColor" />
                </div>
              </div>
              <div className="mt-3">
                <span className="text-xl font-black tracking-tight sm:text-3xl tabular-nums text-slate-900">
                  {watchTimeHours} hrs
                </span>
                <div className="mt-1 flex items-center gap-1 text-xs text-slate-500">
                  <span className="text-[11px] font-normal">Streaming time</span>
                </div>
              </div>
            </Link>

            {/* Balance */}
            <Link
              to="/wallet"
              className="group relative overflow-hidden rounded-2xl border border-purple-100 bg-white p-4 sm:p-5 shadow-sm transition hover:border-purple-300 hover:shadow-md"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 sm:text-sm">
                  Available Balance
                </span>
                <div className="grid h-9 w-9 place-items-center rounded-xl bg-purple-50 text-purple-600">
                  <Wallet size={18} />
                </div>
              </div>
              <div className="mt-3">
                <span className="text-xl font-black tracking-tight sm:text-3xl tabular-nums text-slate-900">
                  {balanceText ?? `${currencySymbol}0.00`}
                </span>
                <div className="mt-1 flex items-center gap-1 text-xs text-slate-500">
                  <span className="text-[11px] font-normal">Wallet balance</span>
                </div>
              </div>
            </Link>
          </section>
        )}

        {/* Quick Access Tiles */}
        <section className="mt-8 sm:mt-10">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 sm:text-sm">
              Quick Access
            </h2>
            <Link
              to="/library"
              className="text-xs font-bold text-blue-600 transition hover:underline"
            >
              See All &gt;
            </Link>
          </div>
          <div className="mt-3 grid grid-cols-4 gap-3 sm:gap-5">
            {quickTiles.map(({ label, icon: Icon, href }) => (
              <Link
                key={label}
                to={href}
                className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 text-center shadow-sm transition hover:border-blue-400 hover:bg-blue-50/40 active:scale-95"
              >
                <div className="grid h-12 w-12 sm:h-14 sm:w-14 place-items-center rounded-xl bg-blue-50 text-blue-600">
                  <Icon size={24} />
                </div>
                <span className="text-xs font-bold text-slate-700 sm:text-sm">{label}</span>
              </Link>
            ))}
          </div>
        </section>

        {gap(2)}

        {/* Continue Watching Section */}
        {railOn("continue_watching") && continueWatchingItems.length > 0 ? (
          <section className="mt-10 sm:mt-12">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold sm:text-xl text-slate-900">Continue Watching</h2>
              <Link
                to="/history"
                className="text-xs font-bold text-blue-600 transition hover:underline"
              >
                See All &gt;
              </Link>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-2">
              {continueWatchingItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 shadow-sm transition hover:border-blue-300"
                >
                  <div className="relative aspect-video w-32 shrink-0 overflow-hidden rounded-xl bg-slate-100 flex items-center justify-center">
                    <div className="grid h-10 w-10 place-items-center rounded-full bg-blue-600 text-white shadow">
                      <Play size={18} fill="currentColor" />
                    </div>
                    {/* Progress bar */}
                    <div className="absolute bottom-0 left-0 right-0 h-1.5 bg-slate-200">
                      <div
                        className="h-full bg-blue-600"
                        style={{ width: `${item.progressPercent ?? 50}%` }}
                      />
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="text-[11px] font-semibold text-blue-600">{item.duration}</span>
                    <h3 className="line-clamp-1 text-sm font-bold text-slate-900 sm:text-base">
                      {item.title}
                    </h3>
                    <p className="line-clamp-1 text-xs text-slate-500">{item.category}</p>
                    {item.channelId ? (
                      <Link
                        to="/channels/$channelId"
                        params={{ channelId: item.channelId }}
                        className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-blue-600 hover:underline"
                      >
                        <Play size={12} fill="currentColor" /> Resume
                      </Link>
                    ) : (
                      <Link
                        to="/content/$assetId"
                        params={{ assetId: item.id }}
                        className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-blue-600 hover:underline"
                      >
                        <Play size={12} fill="currentColor" /> Resume
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* Live Now: real live channels are listed on the Live TV page */}
        {railOn("live_now") ? (
          <section className="mt-10 sm:mt-12">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900 sm:text-xl">
                <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-500" />
                Live Now
              </h2>
              <Link
                to="/live-tv"
                className="text-xs font-bold text-blue-600 transition hover:underline"
              >
                See All &gt;
              </Link>
            </div>
            <Link
              to="/live-tv"
              className="mt-4 flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm hover:border-blue-400"
            >
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-slate-900">
                <Play size={16} className="text-white" fill="white" />
              </div>
              <p className="text-sm font-bold text-slate-900">Browse channels broadcasting now</p>
            </Link>
          </section>
        ) : null}

        {gap(3)}

        {/* New on BQ SQWAD TV: newest approved titles first */}
        {railOn("new_releases") && newItems.length > 0 ? (
          <>
            <TitleRail
              title="New on BQ SQWAD TV"
              items={newItems}
              adSpots={adSpots}
              row={0}
              rows={rows}
            />
            {gap(4)}
          </>
        ) : null}

        {categoryRails.map((rail, i) => (
          <div key={rail.category}>
            <TitleRail
              title={rail.category}
              items={rail.items}
              genre={rail.category}
              adSpots={adSpots}
              row={i < 3 ? 1 + i : -1}
              rows={rows}
            />
            {i < 3 ? gap(5 + i) : null}
            {i === categoryRails.length - 1 && i >= 3 ? gap(8) : null}
          </div>
        ))}

        {/* Trending Now Poster Row */}
        {railOn("trending") ? (
          <section className="mt-10 sm:mt-12">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold sm:text-xl text-slate-900">Trending Now</h2>
              <Link
                to="/movies"
                className="text-xs font-bold text-blue-600 transition hover:underline"
              >
                See All &gt;
              </Link>
            </div>

            {trendingItems.length > 0 ? (
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-4">
                {rowAds(4, "start")}
                {trendingItems.map((item, idx) => [
                  idx === Math.floor(trendingItems.length / 2) && idx > 0 ? (
                    <RowVideoAds
                      key={`ad-mid-${idx}`}
                      slot="home_banner"
                      spots={adSpots}
                      row={4}
                      present={rows}
                      at="middle"
                      fill
                    />
                  ) : null,
                  <Link
                    key={item.id}
                    {...(item.targetType === "channel"
                      ? {
                          to: "/channels/$channelId" as const,
                          params: { channelId: item.channelId ?? item.id },
                        }
                      : {
                          to: "/content/$assetId" as const,
                          params: { assetId: item.id },
                          hash: "play",
                        })}
                    className="group relative overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:border-blue-400 hover:shadow-md active:scale-95"
                  >
                    <div className="relative aspect-[2/3] w-full bg-gradient-to-t from-slate-100 to-slate-200 flex items-end p-3">
                      {item.posterUrl ? (
                        <>
                          <img
                            src={item.posterUrl}
                            alt=""
                            loading="lazy"
                            className="absolute inset-0 h-full w-full object-cover transition duration-300 group-hover:scale-105"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-white via-white/80 to-transparent" />
                        </>
                      ) : null}
                      <span className="absolute left-2 top-2 z-[1] grid h-7 w-7 place-items-center rounded-lg bg-white font-black text-xs text-blue-700 shadow-sm border border-slate-200">
                        #{item.rank ?? idx + 1}
                      </span>
                      <div className="relative w-full">
                        {item.pricePerMinute ? (
                          <span className="rounded-md bg-white/95 px-2 py-0.5 text-[10px] font-semibold text-blue-700 shadow-sm border border-slate-200">
                            {item.priceCurrency
                              ? formatMajorPerMinute(
                                  Number(item.pricePerMinute),
                                  item.priceCurrency,
                                )
                              : `${currencySymbol}${item.pricePerMinute}`}
                            /min
                          </span>
                        ) : null}
                        <h3 className="mt-1.5 line-clamp-1 text-xs font-bold text-slate-900 group-hover:text-blue-600 sm:text-sm">
                          {item.title}
                        </h3>
                        <p className="text-[11px] text-slate-500">{item.category}</p>
                        {item.targetType !== "channel" ? (
                          <TitleStats
                            className="mt-1.5"
                            viewsCount={item.viewsCount}
                            likesCount={item.likesCount}
                            averageStars={item.averageStars}
                            ratingCount={item.ratingCount}
                          />
                        ) : null}
                        <WatchNowBadge className="mt-2" />
                      </div>
                    </div>
                  </Link>,
                ])}
                {rowAds(4, "end")}
              </div>
            ) : (
              <div className="mt-4 rounded-2xl border border-dashed border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                No trending titles yet. Watch content to see it rank here!
              </div>
            )}
          </section>
        ) : null}

        {gap(9)}

        {/* For You / Recommended Rail */}
        <section className="mt-10 sm:mt-12">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold sm:text-xl text-slate-900">For You</h2>
            <Link
              to="/series"
              className="text-xs font-bold text-blue-600 transition hover:underline"
            >
              See All &gt;
            </Link>
          </div>

          {forYouItems.length > 0 ? (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {rowAds(5, "start")}
              {forYouItems.map((item, idx) => [
                idx === Math.floor(forYouItems.length / 2) && idx > 0 ? (
                  <RowVideoAds
                    key={`ad-mid-${idx}`}
                    slot="home_banner"
                    spots={adSpots}
                    row={5}
                    present={rows}
                    at="middle"
                    fill
                  />
                ) : null,
                <Link
                  key={item.id}
                  to="/content/$assetId"
                  params={{ assetId: item.id }}
                  hash="play"
                  className="group relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-3 shadow-sm transition hover:border-blue-400 active:scale-95"
                >
                  <div className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-blue-50 flex items-center justify-center">
                    {item.posterUrl ? (
                      <img
                        src={item.posterUrl}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                      />
                    ) : (
                      <Film size={26} className="text-blue-500 group-hover:scale-110 transition" />
                    )}
                  </div>
                  <div className="mt-2.5">
                    <h3 className="line-clamp-1 text-xs font-bold text-slate-900 group-hover:text-blue-600 sm:text-sm">
                      {item.title}
                    </h3>
                    <p className="line-clamp-1 text-[11px] text-slate-500">{item.category}</p>
                    <TitleStats
                      className="mt-1.5"
                      viewsCount={item.viewsCount}
                      likesCount={item.likesCount}
                      averageStars={item.averageStars}
                      ratingCount={item.ratingCount}
                    />
                    <WatchNowBadge className="mt-2" />
                  </div>
                </Link>,
              ])}
              {rowAds(5, "end")}
            </div>
          ) : (
            <div className="mt-4 rounded-2xl border border-dashed border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
              Explore channels and titles to build your personalized recommendations.
            </div>
          )}
        </section>

        {gap(10)}

        {/* Activity and Refer Friends Dual Cards */}
        <section className={signedIn === false ? "hidden" : "mt-10 grid grid-cols-1 gap-5"}>
          {/* Your Activity Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div className="flex items-center gap-2">
                <Clock size={18} className="text-blue-600" />
                <h2 className="text-base font-bold sm:text-lg text-slate-900">Your Activity</h2>
              </div>
              <Link
                to="/history"
                className="text-xs font-bold text-blue-600 transition hover:underline"
              >
                See All &gt;
              </Link>
            </div>
            <div className="mt-4 divide-y divide-slate-100 space-y-3">
              {recentActivities.length > 0 ? (
                recentActivities.map((act) => (
                  <div key={act.id} className="flex items-center justify-between pt-2">
                    <div className="flex items-center gap-3">
                      <div className="grid h-8 w-8 place-items-center rounded-lg bg-blue-50 text-blue-600">
                        <Play size={14} fill="currentColor" />
                      </div>
                      <div>
                        <p className="text-xs font-bold text-slate-800 sm:text-sm">{act.title}</p>
                        <p className="text-[11px] text-slate-500">{act.timestamp}</p>
                      </div>
                    </div>
                    <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 border border-emerald-200">
                      {act.points}
                    </span>
                  </div>
                ))
              ) : (
                <div className="py-6 text-center text-xs text-slate-500">
                  <p>No recent activity recorded yet.</p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Your viewing sessions and wallet transactions will appear here.
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>
        {gap(11)}
      </main>

      {/* Refer Friends Modal */}

      {/* Shared Mobile Bottom Navigation */}
      <ViewerBottomNav activeTab="home" />
    </div>
  );
}

function TitleRail({
  title,
  items,
  genre,
  adSpots,
  row,
  rows,
}: {
  title: string;
  items: ContentItem[];
  genre?: string;
  /** The page's ad places; video ad cards set for this row play at its start, middle or end. */
  adSpots?: NumberedAdSpot[];
  /** This row's number in the ad layout (-1: no video ads here). */
  row?: number;
  rows?: number[];
}) {
  const middle = Math.floor(items.length / 2);
  const adCard = (at: "start" | "middle" | "end") =>
    !adSpots || row === undefined || row < 0 || !rows ? null : (
      <RowVideoAds
        key={`ad-${at}`}
        slot="home_banner"
        spots={adSpots}
        row={row}
        present={rows}
        at={at}
      />
    );
  return (
    <section className="mt-10 sm:mt-12">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold sm:text-xl text-slate-900">{title}</h2>
        <Link
          to="/movies"
          search={(genre ? { genre } : {}) as never}
          className="text-xs font-bold text-blue-600 transition hover:underline"
        >
          See All &gt;
        </Link>
      </div>
      <div className="mt-4 flex snap-x items-start gap-3 overflow-x-auto pb-2">
        {adCard("start")}
        {items.map((item, i) => [
          i === middle && i > 0 ? adCard("middle") : null,
          <Link
            key={item.id}
            to="/content/$assetId"
            params={{ assetId: item.id }}
            hash="play"
            className="group w-36 shrink-0 snap-start overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:border-blue-400 sm:w-44"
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
                <div className="grid h-full w-full place-items-center">
                  <Film size={28} className="text-blue-500" />
                </div>
              )}
            </div>
            <div className="p-2.5">
              <h3 className="line-clamp-1 text-xs font-bold text-slate-900 group-hover:text-blue-700 sm:text-sm">
                {item.title}
              </h3>
              <p className="line-clamp-1 text-[11px] text-slate-600">{item.category}</p>
              <TitleStats
                className="mt-1.5"
                viewsCount={item.viewsCount}
                likesCount={item.likesCount}
                averageStars={item.averageStars}
                ratingCount={item.ratingCount}
              />
              <WatchNowBadge className="mt-2" />
            </div>
          </Link>,
        ])}
        {adCard("end")}
      </div>
    </section>
  );
}
