import { VideoAdCard } from "@/components/ads/VideoAdCard";
import { formatMajorPerMinute } from "@/lib/format-money";
import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { NumberedRail } from "@/components/discovery/NumberedRail";
import { highlightMatch } from "@/components/discovery/highlight";
import { WatchNowBadge } from "@/components/WatchNowBadge";
import { TitleStats } from "@/components/TitleStats";
import {
  Search,
  ArrowLeft,
  LoaderCircle,
  Mic,
  Tv2,
  Film,
  Clapperboard,
  Smile,
  Users,
  BadgeCheck,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

type SearchItem = {
  id: string;
  kind?: "channel" | "title";
  genre?: string | null;
  isFree?: boolean;
  title: string;
  category: string;
  posterUrl: string | null;
  isLive?: boolean;
  currentProgramme?: string | null;
  pricePerMinute?: string;
  priceCurrency?: string;
  viewsCount?: number;
  likesCount?: number;
  averageStars?: number;
  ratingCount?: number;
  /** Tagged cast who matched the search. */
  castMatches?: Array<{ actorName: string; characterName: string; photoUrl: string | null }>;
};

type Suggestion = {
  id: string;
  title: string;
  producerName: string;
  posterUrl: string | null;
  category: string;
};

type Person = {
  actorName: string;
  photoUrl: string | null;
  characters: string[];
  titleIds: string[];
};

const categories = ["All", "Live TV", "Movies", "Series", "Kids"];

export const Route = createFileRoute("/search")({
  validateSearch: (search: Record<string, unknown>): { q?: string } =>
    typeof search["q"] === "string" && search["q"].trim() ? { q: search["q"].slice(0, 100) } : {},
  component: SearchPage,
  head: () => ({
    meta: [
      { title: "Search Catalogue | BQ SQWAD TV" },
      { name: "description", content: "Search channels, movies, and series on BQ SQWAD TV." },
    ],
  }),
});

function SearchPage() {
  const { q: initialQuery } = Route.useSearch();
  const navigate = useNavigate();
  const [query, setQuery] = useState(initialQuery ?? "");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [popular, setPopular] = useState<string[]>([]);
  const suggestTimer = useRef<number | undefined>(undefined);
  const searchTimer = useRef<number | undefined>(undefined);
  const suggestSeq = useRef(0);
  const searchSeq = useRef(0);
  const [people, setPeople] = useState<Person[]>([]);
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [results, setResults] = useState<SearchItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [searched, setSearched] = useState(false);
  const [currencySymbol, setCurrencySymbol] = useState("₦");
  const [producers, setProducers] = useState<
    Array<{
      slug: string;
      name: string;
      avatarUrl: string | null;
      verified: boolean;
      followerCount: number;
    }>
  >([]);

  useEffect(() => {
    restoreWebSession()
      .then(async (session) =>
        fetch("/api/public/v1/config/client", {
          headers: session ? await getWebAuthHeaders(session) : {},
          cache: "no-store",
        }),
      )
      .then((res) => (res.ok ? res.json() : {}))
      .then((cfg: { currencySymbol?: string }) => {
        if (cfg.currencySymbol) setCurrencySymbol(cfg.currencySymbol);
      })
      .catch(() => {});
  }, []);

  // Popular searches are real: the most searched terms this week, else trending titles.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/public/v1/catalog/search?popular=1");
        const data = res.ok ? ((await res.json()) as { popularSearches?: string[] }) : {};
        let terms = Array.isArray(data.popularSearches) ? data.popularSearches : [];
        // Trending needs an account; signed-out visitors simply get no fallback terms.
        const token = terms.length === 0 ? await restoreWebSession().catch(() => null) : null;
        if (terms.length === 0 && token) {
          const trending = await fetch("/api/public/v1/catalog/trending", {
            headers: await getWebAuthHeaders(token),
          });
          const body = trending.ok
            ? ((await trending.json()) as { trending?: Array<{ title?: string }> })
            : {};
          terms = (body.trending ?? [])
            .map((item) => item.title ?? "")
            .filter((title) => title.length > 0)
            .slice(0, 8);
        }
        if (terms.length === 0) {
          // Visitors (and quiet weeks) still get suggestions: the newest titles on Home.
          const home = await fetch("/api/public/v1/catalog/home");
          const body = home.ok
            ? ((await home.json()) as {
                trending?: Array<{ title?: string }>;
                newArrivals?: Array<{ title?: string }>;
              })
            : {};
          terms = [...(body.trending ?? []), ...(body.newArrivals ?? [])]
            .map((item) => item.title ?? "")
            .filter((title) => title.length > 0)
            .slice(0, 8);
        }
        if (active) setPopular([...new Set(terms)]);
      } catch {
        // no popular searches to show
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(
    () => () => {
      window.clearTimeout(suggestTimer.current);
      window.clearTimeout(searchTimer.current);
    },
    [],
  );

  async function loadSuggestions(text: string) {
    const seq = ++suggestSeq.current;
    try {
      const token = await restoreWebSession();
      const headers = token ? await getWebAuthHeaders(token) : {};
      const res = await fetch(
        "/api/public/v1/catalog/search?suggest=1&q=" +
          encodeURIComponent(text.trim().slice(0, 100)),
        { headers, cache: "no-store" },
      );
      const data = res.ok ? ((await res.json()) as { suggestions?: Suggestion[] }) : {};
      if (seq !== suggestSeq.current) return;
      setSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
      setActiveSuggestion(-1);
    } catch {
      if (seq === suggestSeq.current) setSuggestions([]);
    }
  }

  // Suggestions follow each letter (short wait so typing doesn't flood the server); the
  // full results follow a moment later.
  function onType(value: string) {
    setQuery(value);
    window.clearTimeout(suggestTimer.current);
    window.clearTimeout(searchTimer.current);
    if (!value.trim()) {
      suggestSeq.current++;
      setSuggestions([]);
      setSuggestOpen(false);
      void executeSearch("");
      return;
    }
    setSuggestOpen(true);
    suggestTimer.current = window.setTimeout(() => void loadSuggestions(value), 180);
    if (value.trim().length >= 2) {
      searchTimer.current = window.setTimeout(() => void executeSearch(value), 450);
    }
  }

  function pickSuggestion(item: Suggestion) {
    setSuggestOpen(false);
    // Count the search the viewer finished with.
    void fetch(
      "/api/public/v1/catalog/search?suggest=1&log=1&q=" +
        encodeURIComponent(query.trim().slice(0, 100)),
    ).catch(() => undefined);
    void navigate({ to: "/content/$assetId", params: { assetId: item.id }, hash: "play" });
  }

  function runSearch(text: string) {
    window.clearTimeout(suggestTimer.current);
    window.clearTimeout(searchTimer.current);
    setSuggestOpen(false);
    setQuery(text);
    void executeSearch(text, true);
  }

  // Opening /search?q=Name (for example from an actor on a title page) searches straight away.
  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
      void executeSearch(initialQuery);
    }
  }, [initialQuery]);

  async function executeSearch(searchQuery: string, log = false) {
    const seq = ++searchSeq.current;
    if (!searchQuery.trim()) {
      setPeople([]);
      setResults([]);
      setSearched(false);
      return;
    }
    setBusy(true);
    setSearched(true);
    try {
      const token = await restoreWebSession();
      const headers = token ? await getWebAuthHeaders(token) : {};
      const response = await fetch(
        "/api/public/v1/catalog/search?" +
          (log ? "log=1&" : "") +
          "q=" +
          encodeURIComponent(searchQuery.trim().slice(0, 100)),
        { headers, cache: "no-store" },
      );
      // A newer search started while this one was loading; keep the newer results.
      if (seq !== searchSeq.current) return;
      if (response.ok) {
        const data = (await response.json()) as {
          results?: SearchItem[];
          channels?: SearchItem[];
          people?: Person[];
          producers?: Array<{
            slug: string;
            name: string;
            avatarUrl: string | null;
            verified: boolean;
            followerCount: number;
          }>;
        };
        const items = data.results || data.channels || [];
        setResults(Array.isArray(items) ? items : []);
        setProducers(Array.isArray(data.producers) ? data.producers : []);
        setPeople(Array.isArray(data.people) ? data.people : []);
      } else {
        setPeople([]);
        setResults([]);
        setProducers([]);
      }
    } catch {
      setResults([]);
    } finally {
      if (seq === searchSeq.current) setBusy(false);
    }
  }

  function handleVoiceSearch() {
    if ("webkitSpeechRecognition" in window || "SpeechRecognition" in window) {
      // @ts-expect-error speech recognition browser global
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      const recognition = new SpeechRecognition();
      recognition.lang = "en-US";
      recognition.onresult = (event: { results: Array<Array<{ transcript: string }>> }) => {
        const transcript = event.results?.[0]?.[0]?.transcript;
        if (transcript) runSearch(transcript);
      };
      recognition.start();
    }
  }

  const filteredResults = results.filter((item) => {
    if (selectedCategory === "All") return true;
    return item.category.toLowerCase().includes(selectedCategory.toLowerCase());
  });
  const titleResults = filteredResults.filter((item) => item.kind === "title");
  const channelResults = filteredResults.filter((item) => item.kind !== "title");
  const showSuggestions = suggestOpen && query.trim().length > 0 && suggestions.length > 0;

  return (
    <main className="min-h-screen bg-gradient-to-b from-[#030B2A] via-[#07143D] to-[#0A1A4A] px-4 py-8 text-white sm:px-8">
      <div className="mx-auto max-w-4xl">
        <div className="flex items-center justify-between pb-6 border-b border-white/10">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-[#00D8F5] hover:underline"
          >
            <ArrowLeft size={18} /> Home
          </Link>
          <BrandLogo variant="horizontal" className="h-7 w-auto" />
        </div>

        {/* Search Bar */}
        <div className="mt-8">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const picked = showSuggestions ? suggestions[activeSuggestion] : undefined;
              if (picked) pickSuggestion(picked);
              else runSearch(query);
            }}
            className="relative flex items-center"
            role="search"
          >
            <Search className="absolute left-4 h-5 w-5 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => onType(e.target.value)}
              onFocus={() => setSuggestOpen(true)}
              onBlur={() => window.setTimeout(() => setSuggestOpen(false), 150)}
              onKeyDown={(e) => {
                if (!showSuggestions) return;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActiveSuggestion((i) => Math.min(suggestions.length - 1, i + 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActiveSuggestion((i) => Math.max(-1, i - 1));
                } else if (e.key === "Escape") {
                  setSuggestOpen(false);
                }
              }}
              role="combobox"
              aria-expanded={showSuggestions}
              aria-controls="search-suggestions"
              aria-autocomplete="list"
              autoComplete="off"
              placeholder="Search channels, movies, series..."
              className="w-full rounded-2xl border border-white/15 bg-[#0C1738]/90 py-3.5 pl-12 pr-12 text-sm text-white placeholder-slate-400 backdrop-blur-md focus:border-[#00D8F5] focus:outline-none"
            />
            <button
              type="button"
              onClick={handleVoiceSearch}
              className="absolute right-4 text-slate-400 hover:text-[#00D8F5]"
              title="Voice search"
            >
              <Mic size={18} />
            </button>
            {showSuggestions ? (
              <ul
                id="search-suggestions"
                role="listbox"
                className="absolute left-0 right-0 top-full z-30 mt-2 overflow-hidden rounded-2xl border border-white/15 bg-[#0C1738] shadow-2xl"
              >
                {suggestions.map((item, i) => (
                  <li key={item.id} role="option" aria-selected={i === activeSuggestion}>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pickSuggestion(item)}
                      onMouseEnter={() => setActiveSuggestion(i)}
                      className={`flex w-full items-center gap-3 px-3 py-2 text-left ${
                        i === activeSuggestion ? "bg-white/10" : "hover:bg-white/5"
                      }`}
                    >
                      <span className="h-12 w-9 shrink-0 overflow-hidden rounded-md bg-[#142456]">
                        {item.posterUrl ? (
                          <img src={item.posterUrl} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <Film className="m-auto mt-3 h-5 w-5 text-sky-400" />
                        )}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-white">
                          {highlightMatch(item.title, query)}
                        </span>
                        <span className="block truncate text-[11px] text-slate-400">
                          {item.producerName || item.category}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </form>

          {!searched && popular.length > 0 ? (
            <div className="mt-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Popular searches
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {popular.map((term) => (
                  <button
                    key={term}
                    type="button"
                    onClick={() => runSearch(term)}
                    className="rounded-xl border border-cyan-400/30 bg-[#00D8F5]/10 px-3 py-1 text-xs font-semibold text-[#00D8F5] hover:bg-[#00D8F5]/20"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* Category Filter Pills */}
          <div className="mt-4 flex flex-wrap gap-2">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                  selectedCategory === cat
                    ? "bg-[#00D8F5] text-[#030B2A] shadow-md shadow-[#00D8F5]/20"
                    : "border border-white/10 bg-[#0C1738] text-slate-300 hover:border-white/20"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Results Area */}
        <section className="mt-8 space-y-8">
          {/* Actors and actresses tagged by producers */}
          {people.length > 0 && (
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2">
                <Clapperboard className="h-4 w-4 text-[#00D8F5]" />
                Cast ({people.length})
              </h3>
              <div className="flex gap-4 overflow-x-auto pb-2">
                {people.map((person) => (
                  <div key={person.actorName} className="w-24 shrink-0 text-center">
                    <div className="mx-auto h-20 w-20 overflow-hidden rounded-full border border-white/15 bg-[#0C1738] flex items-center justify-center text-lg font-bold text-[#00D8F5]">
                      {person.photoUrl ? (
                        <img
                          src={person.photoUrl}
                          alt={person.actorName}
                          className="h-full w-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        person.actorName.charAt(0)
                      )}
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs font-bold text-white">
                      {person.actorName}
                    </p>
                    {person.characters.length > 0 && (
                      <p className="line-clamp-2 text-[11px] text-slate-400">
                        as {person.characters.join(", ")}
                      </p>
                    )}
                    <p className="text-[10px] text-[#00D8F5]">
                      {person.titleIds.length} {person.titleIds.length === 1 ? "title" : "titles"}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Rule N10: Matching Producers */}
          {producers.length > 0 && (
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2">
                <Users className="h-4 w-4 text-[#00D8F5]" />
                Producers ({producers.length})
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {producers.map((p) => (
                  <Link
                    key={p.slug}
                    to="/p/$slug"
                    params={{ slug: p.slug }}
                    className="flex items-center gap-3 p-3 rounded-2xl border border-white/10 bg-[#0C1738] hover:border-[#00D8F5]/50 transition group"
                  >
                    <div className="w-10 h-10 rounded-full overflow-hidden bg-primary/20 shrink-0 flex items-center justify-center font-bold text-sm text-[#00D8F5]">
                      {p.avatarUrl ? (
                        <img
                          src={p.avatarUrl}
                          alt={p.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        p.name.charAt(0)
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-xs text-white truncate group-hover:text-[#00D8F5]">
                          {p.name}
                        </span>
                        {p.verified && (
                          <BadgeCheck className="w-3.5 h-3.5 fill-cyan-400 text-[#0C1738] shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 truncate">
                        {p.followerCount} followers • View Profile
                      </p>
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          )}
          {busy ? (
            <div className="flex items-center justify-center py-16">
              <LoaderCircle className="h-8 w-8 animate-spin text-[#00D8F5]" />
            </div>
          ) : searched && filteredResults.length === 0 ? (
            <div className="rounded-3xl border border-white/10 bg-[#0C1738]/60 p-8 text-center backdrop-blur-md">
              <p className="text-base font-bold text-white">No matches found</p>
              <p className="mt-2 text-xs text-slate-400">
                {popular.length > 0
                  ? "Try searching for something else, or tap one of these popular searches:"
                  : "Try searching for something else."}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {popular.map((pill) => (
                  <button
                    key={pill}
                    type="button"
                    onClick={() => runSearch(pill)}
                    className="rounded-xl border border-cyan-400/30 bg-[#00D8F5]/10 px-3 py-1 text-xs font-semibold text-[#00D8F5] hover:bg-[#00D8F5]/20"
                  >
                    {pill}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              <NumberedRail
                tone="dark"
                className=""
                title={`Movies & series (${titleResults.length})`}
                items={titleResults.map((item) => ({
                  id: item.id,
                  title: item.title,
                  channelTitle:
                    (item as SearchItem & { channelTitle?: string }).channelTitle ?? null,
                  posterUrl: item.posterUrl,
                  averageStars: item.averageStars ?? 0,
                  ratingCount: item.ratingCount ?? 0,
                }))}
              />
              {/* Video ads sit with the results like a movie card, same size as the cards. */}
              <div className="flex snap-x gap-3 overflow-x-auto pb-1">
                <VideoAdCard slot="web_banner" place={0} places={1} />
              </div>
              {channelResults.length > 0 ? (
                <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2">
                  <Tv2 className="h-4 w-4 text-[#00D8F5]" />
                  Channels ({channelResults.length})
                </h3>
              ) : null}
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {channelResults.map((item) => {
                  const body = (
                    <div
                      className="aspect-[2/3] w-full bg-gradient-to-t from-[#030B2A] to-[#142456] bg-cover bg-center flex items-end p-3"
                      style={
                        item.posterUrl
                          ? {
                              backgroundImage: `linear-gradient(to top, rgba(3,11,42,.95), rgba(3,11,42,.1)), url(${JSON.stringify(item.posterUrl)})`,
                            }
                          : undefined
                      }
                    >
                      <div className="w-full">
                        <span className="rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-[#00D8F5]">
                          {item.kind === "title"
                            ? item.isFree
                              ? "Free"
                              : "Pay per minute"
                            : item.pricePerMinute
                              ? `${
                                  item.priceCurrency
                                    ? formatMajorPerMinute(
                                        Number(item.pricePerMinute),
                                        item.priceCurrency,
                                      )
                                    : `${currencySymbol}${item.pricePerMinute}`
                                }/min`
                              : item.isLive
                                ? "Live now"
                                : "Channel"}
                        </span>
                        <h3 className="mt-1 line-clamp-1 text-xs font-bold text-white group-hover:text-[#00D8F5]">
                          {item.title}
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          {item.category}
                          {item.genre ? ` · ${item.genre}` : ""}
                        </p>
                        {item.castMatches && item.castMatches.length > 0 ? (
                          <p className="mt-1 line-clamp-2 text-[11px] font-semibold text-cyan-200">
                            Starring{" "}
                            {item.castMatches
                              .slice(0, 2)
                              .map((m) =>
                                m.characterName
                                  ? `${m.actorName} as ${m.characterName}`
                                  : m.actorName,
                              )
                              .join(", ")}
                          </p>
                        ) : null}
                        {item.kind === "title" ? (
                          <TitleStats
                            tone="dark"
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
                  );
                  const cardClass =
                    "group overflow-hidden rounded-2xl border border-white/10 bg-[#0C1738] transition hover:border-[#00D8F5]/50 hover:shadow-lg";
                  return item.kind === "title" ? (
                    <Link
                      key={"title:" + item.id}
                      to="/content/$assetId"
                      params={{ assetId: item.id }}
                      hash="play"
                      className={cardClass}
                    >
                      {body}
                    </Link>
                  ) : (
                    <Link
                      key={"channel:" + item.id}
                      to="/channels/$channelId"
                      params={{ channelId: item.id }}
                      className={cardClass}
                    >
                      {body}
                    </Link>
                  );
                })}
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
