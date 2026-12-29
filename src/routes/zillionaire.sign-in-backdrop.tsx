import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Plus, RotateCcw, Save, Star, X } from "lucide-react";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { ConsoleShell, ConsoleWelcomeBanner } from "@/components/ConsoleShell";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/zillionaire/sign-in-backdrop")({
  component: SignInBackdropRoute,
  head: () => ({
    meta: [{ title: "Sign-in Background | Zillionaire Control Centre" }],
  }),
});

type ShellAccount = Parameters<typeof ConsoleShell>[0]["account"];

type BackdropSettings = {
  enabled: boolean;
  includeTopRated: boolean;
  includeTrending: boolean;
  titleIds: string[];
};

type PickableTitle = {
  id: string;
  title: string;
  posterUrl: string | null;
  averageStars: number;
  ratingCount: number;
  adultOnly: boolean;
};

const MAX_PICKS = 24;

function SignInBackdropRoute() {
  return (
    <ConsolePageGuard
      role="zillionaire"
      module="catalog"
      title="Sign-in Background"
      description="Choose the movie posters that float behind the sign-in and sign-up screens."
    >
      {({ token, account, onLock }) => (
        <SignInBackdropPage
          token={token}
          account={account as ShellAccount}
          {...(onLock ? { onLock } : {})}
        />
      )}
    </ConsolePageGuard>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-1 h-4 w-4 accent-cyan-500"
      />
      <span>
        <span className="block font-semibold text-white">{label}</span>
        <span className="block text-xs text-slate-400">{hint}</span>
      </span>
    </label>
  );
}

function SignInBackdropPage({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ShellAccount;
  onLock?: () => void;
}) {
  const [settings, setSettings] = useState<BackdropSettings | null>(null);
  const [saved, setSaved] = useState("");
  const [titles, setTitles] = useState<PickableTitle[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      const headers = await getWebAuthHeaders(token);
      const res = await fetch("/api/public/v1/zillionaire/auth-backdrop", {
        headers,
        cache: "no-store",
      });
      const data = (await res.json()) as {
        settings?: BackdropSettings;
        titles?: PickableTitle[];
        message?: string;
      };
      if (!res.ok || !data.settings) {
        throw new Error(data.message || "Could not load the sign-in background settings.");
      }
      setSettings(data.settings);
      setSaved(JSON.stringify(data.settings));
      setTitles(data.titles ?? []);
    } catch (error) {
      setNotice({
        tone: "error",
        text:
          error instanceof Error
            ? error.message
            : "Could not load the sign-in background settings.",
      });
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const byId = useMemo(() => new Map(titles.map((title) => [title.id, title])), [titles]);
  const dirty = settings !== null && JSON.stringify(settings) !== saved;
  const picks = useMemo(() => settings?.titleIds ?? [], [settings]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return titles
      .filter((title) => !picks.includes(title.id))
      .filter((title) => !q || title.title.toLowerCase().includes(q))
      .slice(0, 30);
  }, [titles, picks, query]);

  function update(patch: Partial<BackdropSettings>) {
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= picks.length) return;
    const next = [...picks];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    update({ titleIds: next });
  }

  async function save() {
    if (!settings) return;
    setSaving(true);
    setNotice(null);
    try {
      const headers = await getWebAuthHeaders(token);
      const res = await fetch("/api/public/v1/zillionaire/auth-backdrop", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(settings),
      });
      const data = (await res.json()) as { settings?: BackdropSettings; message?: string };
      if (!res.ok) throw new Error(data.message || "Could not save the sign-in background.");
      const next = data.settings ?? settings;
      setSettings(next);
      setSaved(JSON.stringify(next));
      setNotice({
        tone: "ok",
        text: "Saved. New visitors see the updated poster wall within a few minutes.",
      });
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not save the sign-in background.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="Sign-in Background"
      subtitle="Movie posters that float behind sign-in and sign-up on the website and Android app"
      account={account ?? null}
      {...(onLock ? { onLock } : {})}
      activePath="/zillionaire/sign-in-backdrop"
    >
      <div className="space-y-6">
        <ConsoleWelcomeBanner
          title="Poster wall"
          subtitle="Your picked titles show first, then top-rated and trending titles fill the rest. 18+ titles never appear, because visitors are not signed in yet."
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

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void save()}
            disabled={!dirty || saving || loading}
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? "Saving…" : "Save changes"}
          </button>
          <button
            type="button"
            onClick={() => setSettings(JSON.parse(saved) as BackdropSettings)}
            disabled={!dirty || saving}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            Undo changes
          </button>
        </div>

        {loading || !settings ? (
          <p className="text-sm text-slate-400">Loading sign-in background…</p>
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-3">
              <Toggle
                label="Show the poster wall"
                hint="Off shows a plain dark background instead."
                checked={settings.enabled}
                onChange={(enabled) => update({ enabled })}
              />
              <Toggle
                label="Add top-rated titles"
                hint="Highest viewer ratings fill free places."
                checked={settings.includeTopRated}
                onChange={(includeTopRated) => update({ includeTopRated })}
              />
              <Toggle
                label="Add trending titles"
                hint="Most watched right now fill free places."
                checked={settings.includeTrending}
                onChange={(includeTrending) => update({ includeTrending })}
              />
            </div>

            <section className="rounded-xl border border-slate-800 bg-slate-950/60">
              <header className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                <h2 className="font-bold text-white">Your picks (shown first)</h2>
                <span className="text-xs text-slate-400">
                  {picks.length} of {MAX_PICKS}
                </span>
              </header>
              {picks.length === 0 ? (
                <p className="px-4 py-5 text-sm text-slate-400">
                  No picks yet. Add titles below, or leave it empty to use top-rated and trending
                  titles only.
                </p>
              ) : (
                <ol className="divide-y divide-slate-800">
                  {picks.map((id, index) => {
                    const title = byId.get(id);
                    return (
                      <li key={id} className="flex items-center gap-3 px-4 py-2.5">
                        <span className="w-8 font-mono text-sm font-bold text-cyan-400">
                          #{index + 1}
                        </span>
                        {title?.posterUrl ? (
                          <img
                            src={title.posterUrl}
                            alt=""
                            className="h-14 w-10 rounded object-cover"
                          />
                        ) : (
                          <span className="h-14 w-10 rounded bg-slate-800" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold text-white">
                            {title?.title ?? "Title no longer published"}
                          </p>
                          <p className="text-xs text-slate-500">
                            {title?.adultOnly
                              ? "18+ — hidden from the sign-in wall"
                              : title
                                ? `★ ${title.averageStars.toFixed(1)} · ${title.ratingCount} ratings`
                                : "Skipped until it is published again"}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label="Move up"
                          disabled={index === 0}
                          onClick={() => move(index, -1)}
                          className="rounded-md p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                        >
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          aria-label="Move down"
                          disabled={index === picks.length - 1}
                          onClick={() => move(index, 1)}
                          className="rounded-md p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                        >
                          <ArrowDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          aria-label="Remove"
                          onClick={() => update({ titleIds: picks.filter((pick) => pick !== id) })}
                          className="rounded-md p-2 text-red-300 hover:bg-red-950/60"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>

            <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <h2 className="font-bold text-white">Add titles</h2>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search published titles with a poster"
                className="mt-3 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder:text-slate-500"
              />
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                {results.map((title) => (
                  <button
                    key={title.id}
                    type="button"
                    disabled={picks.length >= MAX_PICKS || title.adultOnly}
                    onClick={() => update({ titleIds: [...picks, title.id] })}
                    className="group relative overflow-hidden rounded-lg border border-slate-800 text-left disabled:opacity-40"
                  >
                    {title.posterUrl ? (
                      <img
                        src={title.posterUrl}
                        alt=""
                        className="aspect-[2/3] w-full object-cover"
                      />
                    ) : null}
                    <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-2 pt-6">
                      <span className="line-clamp-2 text-xs font-bold text-white">
                        {title.title}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1 text-[10px] text-amber-300">
                        <Star className="h-3 w-3" />
                        {title.adultOnly ? "18+" : title.averageStars.toFixed(1)}
                      </span>
                    </span>
                    <span className="absolute right-1.5 top-1.5 rounded-full bg-cyan-600 p-1 text-white opacity-0 transition group-hover:opacity-100">
                      <Plus className="h-3.5 w-3.5" />
                    </span>
                  </button>
                ))}
                {results.length === 0 && (
                  <p className="col-span-full text-sm text-slate-400">No matching titles.</p>
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </ConsoleShell>
  );
}
