import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Pencil, Plus, Save, Search, Trash2, X } from "lucide-react";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { ConsoleShell, ConsoleWelcomeBanner } from "@/components/ConsoleShell";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/zillionaire/search-tuning")({
  component: SearchTuningRoute,
  head: () => ({
    meta: [{ title: "Search Tuning & Synonyms | Zillionaire Control Centre" }],
  }),
});

type ShellAccount = Parameters<typeof ConsoleShell>[0]["account"];

interface Rule {
  id: string;
  queryTerm: string;
  synonyms: string[];
  pinnedAssetId: string | null;
  boostAssetIds: string[];
  boostMultiplier: number;
  hiddenAssetIds: string[];
  active: boolean;
  searchesThisWeek: number;
  updatedAt?: string | null;
}

interface Draft {
  id?: string;
  queryTerm: string;
  synonyms: string;
  pinned: TitleRef | null;
  boosts: TitleRef[];
  boostMultiplier: number;
  hidden: TitleRef[];
  active: boolean;
}

type TitleRef = { id: string; title: string };

const emptyDraft: Draft = {
  queryTerm: "",
  synonyms: "",
  pinned: null,
  boosts: [],
  boostMultiplier: 1.5,
  hidden: [],
  active: true,
};

function SearchTuningRoute() {
  return (
    <ConsolePageGuard
      role="zillionaire"
      module="catalog"
      title="Search Tuning"
      description="Synonyms, pinned and hidden results, and the Top Rated rule."
    >
      {({ token, account, onLock }) => (
        <SearchTuningPage
          token={token}
          account={account as ShellAccount}
          {...(onLock ? { onLock } : {})}
        />
      )}
    </ConsolePageGuard>
  );
}

/** Finds live titles by name so a rule can pin, boost or hide them. */
function TitlePicker({
  label,
  onPick,
  exclude,
}: {
  label: string;
  onPick: (title: TitleRef) => void;
  exclude: string[];
}) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<TitleRef[]>([]);
  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) {
      setFound([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          "/api/public/v1/catalog/search?suggest=1&q=" + encodeURIComponent(q.slice(0, 100)),
        );
        const data = res.ok ? ((await res.json()) as { suggestions?: TitleRef[] }) : {};
        setFound((data.suggestions ?? []).filter((t) => !exclude.includes(t.id)));
      } catch {
        setFound([]);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [text, exclude]);
  return (
    <div className="relative">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={label}
        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
      />
      {found.length > 0 ? (
        <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-slate-700 bg-slate-900 shadow-xl">
          {found.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => {
                  onPick({ id: t.id, title: t.title });
                  setText("");
                  setFound([]);
                }}
                className="block w-full px-3 py-2 text-left text-sm text-slate-200 hover:bg-slate-800"
              >
                {t.title}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Chips({ items, onRemove }: { items: TitleRef[]; onRemove: (id: string) => void }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {items.map((t) => (
        <span
          key={t.id}
          className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-3 py-1 text-xs text-slate-200"
        >
          {t.title || t.id}
          <button type="button" onClick={() => onRemove(t.id)} aria-label={`Remove ${t.title}`}>
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

function SearchTuningPage({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ShellAccount;
  onLock?: () => void;
}) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [popular, setPopular] = useState<Array<{ term: string; thisWeek: number; total: number }>>(
    [],
  );
  const [minRatings, setMinRatings] = useState(10);
  const [savedMin, setSavedMin] = useState(10);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getWebAuthHeaders(token);
      const res = await fetch("/api/public/v1/zillionaire/search-tuning", {
        headers,
        cache: "no-store",
      });
      const data = (await res.json()) as {
        rules?: Rule[];
        assetTitles?: Record<string, string>;
        popularSearches?: Array<{ term: string; thisWeek: number; total: number }>;
        settings?: { topRatedMinRatings: number };
        message?: string;
      };
      if (!res.ok) throw new Error(data.message || "Could not load search tuning.");
      setRules(data.rules ?? []);
      setTitles(data.assetTitles ?? {});
      setPopular(data.popularSearches ?? []);
      const min = data.settings?.topRatedMinRatings ?? 10;
      setMinRatings(min);
      setSavedMin(min);
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load search tuning.",
      });
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function post(body: unknown, okText: string) {
    setBusy(true);
    setNotice(null);
    try {
      const headers = await getWebAuthHeaders(token);
      const res = await fetch("/api/public/v1/zillionaire/search-tuning", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) throw new Error(data.message || "Could not save.");
      setNotice({ tone: "ok", text: okText });
      await load();
      return true;
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not save.",
      });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const ref = (id: string): TitleRef => ({ id, title: titles[id] || id });
  const edit = (rule: Rule) =>
    setDraft({
      id: rule.id,
      queryTerm: rule.queryTerm,
      synonyms: rule.synonyms.join(", "),
      pinned: rule.pinnedAssetId ? ref(rule.pinnedAssetId) : null,
      boosts: rule.boostAssetIds.map(ref),
      boostMultiplier: rule.boostMultiplier,
      hidden: rule.hiddenAssetIds.map(ref),
      active: rule.active,
    });

  async function saveDraft() {
    if (!draft) return;
    const ok = await post(
      {
        action: "save",
        ...(draft.id ? { id: draft.id } : {}),
        queryTerm: draft.queryTerm.trim(),
        synonyms: draft.synonyms
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        pinnedAssetId: draft.pinned?.id ?? null,
        boostAssetIds: draft.boosts.map((t) => t.id),
        boostMultiplier: draft.boostMultiplier,
        hiddenAssetIds: draft.hidden.map((t) => t.id),
        active: draft.active,
      },
      "Saved. Search results follow this rule within a minute.",
    );
    if (ok) setDraft(null);
  }

  const used = draft
    ? [draft.pinned?.id, ...draft.boosts.map((t) => t.id), ...draft.hidden.map((t) => t.id)].filter(
        (id): id is string => !!id,
      )
    : [];

  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="Search Tuning"
      subtitle="Synonyms, pinned and hidden results, and the Top Rated rule"
      account={account ?? null}
      {...(onLock ? { onLock } : {})}
      activePath="/zillionaire/search-tuning"
    >
      <div className="space-y-6">
        <ConsoleWelcomeBanner
          title="Search tuning"
          subtitle="Make a search find the right titles: add other words viewers type for the same thing, pin a title to the top, push titles up, or hide titles from a search. Counts below are real searches from this week."
        />

        {notice ? (
          <p
            role="status"
            className={
              notice.tone === "ok"
                ? "rounded-xl border border-emerald-700 bg-emerald-950/50 px-4 py-3 text-sm text-emerald-200"
                : "rounded-xl border border-red-800 bg-red-950/50 px-4 py-3 text-sm text-red-200"
            }
          >
            {notice.text}
          </p>
        ) : null}

        <section className="rounded-2xl border border-slate-800 bg-slate-950 p-5">
          <h2 className="text-base font-bold text-white">Top Rated row on the home screen</h2>
          <p className="mt-1 text-sm text-slate-400">
            A title needs at least this many viewer ratings before it is ranked in Top Rated or used
            in the spotlight card. Newer titles with good ratings are placed higher.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <input
              type="number"
              min={1}
              max={1000}
              value={minRatings}
              onChange={(e) => setMinRatings(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
              className="w-28 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              aria-label="Minimum ratings"
            />
            <span className="text-sm text-slate-400">ratings</span>
            <button
              type="button"
              disabled={busy || loading || minRatings === savedMin}
              onClick={() =>
                void post(
                  { action: "settings", topRatedMinRatings: minRatings },
                  "Saved. The home screen uses the new minimum straight away.",
                )
              }
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              <Save className="h-4 w-4" /> Save
            </button>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-950 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-white">Search rules ({rules.length})</h2>
            <button
              type="button"
              onClick={() => setDraft({ ...emptyDraft })}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-bold text-white hover:bg-cyan-500"
            >
              <Plus className="h-4 w-4" /> New rule
            </button>
          </div>

          {draft ? (
            <div className="mt-4 space-y-4 rounded-xl border border-cyan-800 bg-slate-900/60 p-4">
              <label className="block text-sm text-slate-300">
                When a viewer searches for
                <input
                  value={draft.queryTerm}
                  onChange={(e) => setDraft({ ...draft, queryTerm: e.target.value })}
                  placeholder="e.g. nollywood"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="block text-sm text-slate-300">
                Also look for these words (comma separated)
                <input
                  value={draft.synonyms}
                  onChange={(e) => setDraft({ ...draft, synonyms: e.target.value })}
                  placeholder="e.g. nigerian movies, naija"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                />
              </label>
              <div className="text-sm text-slate-300">
                Pin this title at number 1
                <div className="mt-1">
                  {draft.pinned ? (
                    <Chips
                      items={[draft.pinned]}
                      onRemove={() => setDraft({ ...draft, pinned: null })}
                    />
                  ) : (
                    <TitlePicker
                      label="Type a title name…"
                      exclude={used}
                      onPick={(t) => setDraft({ ...draft, pinned: t })}
                    />
                  )}
                </div>
              </div>
              <div className="text-sm text-slate-300">
                Push these titles higher
                <div className="mt-1 flex flex-wrap items-center gap-3">
                  <div className="min-w-[220px] flex-1">
                    <TitlePicker
                      label="Type a title name…"
                      exclude={used}
                      onPick={(t) => setDraft({ ...draft, boosts: [...draft.boosts, t] })}
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-400">
                    Boost
                    <select
                      value={draft.boostMultiplier}
                      onChange={(e) =>
                        setDraft({ ...draft, boostMultiplier: Number(e.target.value) })
                      }
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white"
                    >
                      {[1.25, 1.5, 2, 3, 5].map((v) => (
                        <option key={v} value={v}>
                          {v}×
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <Chips
                  items={draft.boosts}
                  onRemove={(id) =>
                    setDraft({ ...draft, boosts: draft.boosts.filter((t) => t.id !== id) })
                  }
                />
              </div>
              <div className="text-sm text-slate-300">
                Hide these titles from this search
                <div className="mt-1">
                  <TitlePicker
                    label="Type a title name…"
                    exclude={used}
                    onPick={(t) => setDraft({ ...draft, hidden: [...draft.hidden, t] })}
                  />
                </div>
                <Chips
                  items={draft.hidden}
                  onRemove={(id) =>
                    setDraft({ ...draft, hidden: draft.hidden.filter((t) => t.id !== id) })
                  }
                />
              </div>
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={draft.active}
                  onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
                />
                Rule is on
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy || !draft.queryTerm.trim()}
                  onClick={() => void saveDraft()}
                  className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" /> {busy ? "Saving…" : "Save rule"}
                </button>
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          {loading ? (
            <p className="mt-4 text-sm text-slate-400">Loading…</p>
          ) : rules.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">
              No rules yet. Search already matches title, cast, genre, category and producer names
              on its own; add a rule only when a search needs help.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Search</th>
                    <th className="py-2 pr-3">Also matches</th>
                    <th className="py-2 pr-3">Pinned</th>
                    <th className="py-2 pr-3">Boosted / hidden</th>
                    <th className="py-2 pr-3">This week</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 text-slate-200">
                  {rules.map((rule) => (
                    <tr key={rule.id}>
                      <td className="py-2 pr-3 font-bold text-cyan-400">"{rule.queryTerm}"</td>
                      <td className="py-2 pr-3 text-xs">{rule.synonyms.join(", ") || "—"}</td>
                      <td className="py-2 pr-3 text-xs">
                        {rule.pinnedAssetId
                          ? titles[rule.pinnedAssetId] || rule.pinnedAssetId
                          : "—"}
                      </td>
                      <td className="py-2 pr-3 text-xs">
                        {rule.boostAssetIds.length} boosted ({rule.boostMultiplier}×) ·{" "}
                        {rule.hiddenAssetIds.length} hidden
                      </td>
                      <td className="py-2 pr-3 font-mono">
                        {rule.searchesThisWeek.toLocaleString()}
                      </td>
                      <td className="py-2 pr-3 text-xs">{rule.active ? "On" : "Off"}</td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={() => edit(rule)}
                          className="mr-2 inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white"
                        >
                          <Pencil className="h-3.5 w-3.5" /> Edit
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (window.confirm(`Delete the rule for "${rule.queryTerm}"?`))
                              void post({ action: "delete", id: rule.id }, "Rule deleted.");
                          }}
                          className="inline-flex items-center gap-1 text-xs text-red-300 hover:text-red-200"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-950 p-5">
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Search className="h-4 w-4 text-cyan-400" /> What viewers searched
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Searches that found something, counted when a viewer presses Enter, taps a popular
            search or picks a suggestion. The most searched words appear as “Popular searches” on
            the viewer search page.
          </p>
          {popular.length === 0 ? (
            <p className="mt-3 text-sm text-slate-400">No searches counted yet.</p>
          ) : (
            <table className="mt-3 w-full max-w-xl text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Search</th>
                  <th className="py-2 pr-3">This week</th>
                  <th className="py-2">All time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 text-slate-200">
                {popular.map((row) => (
                  <tr key={row.term}>
                    <td className="py-2 pr-3">{row.term}</td>
                    <td className="py-2 pr-3 font-mono">{row.thisWeek.toLocaleString()}</td>
                    <td className="py-2 font-mono">{row.total.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </ConsoleShell>
  );
}
