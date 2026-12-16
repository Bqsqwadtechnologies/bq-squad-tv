import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Eye, EyeOff, RotateCcw, Save } from "lucide-react";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { ConsoleShell, ConsoleWelcomeBanner } from "@/components/ConsoleShell";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/zillionaire/trending-rails")({
  component: TrendingRailsRoute,
  head: () => ({
    meta: [{ title: "Trending & Rails Editor | Zillionaire Control Centre" }],
  }),
});

interface HomeRail {
  id: string;
  label: string;
  enabled: boolean;
  order: number;
  description?: string;
}

type ShellAccount = Parameters<typeof ConsoleShell>[0]["account"];

function TrendingRailsRoute() {
  return (
    <ConsolePageGuard
      role="zillionaire"
      module="catalog"
      title="Trending & Rails Editor"
      description="Choose which rows appear on the viewer home page and in what order."
    >
      {({ token, account, onLock }) => (
        <TrendingRailsPage
          token={token}
          account={account as ShellAccount}
          {...(onLock ? { onLock } : {})}
        />
      )}
    </ConsolePageGuard>
  );
}

function moveRail(rails: HomeRail[], index: number, delta: number): HomeRail[] {
  const target = index + delta;
  if (target < 0 || target >= rails.length) return rails;
  const next = [...rails];
  const [moved] = next.splice(index, 1);
  if (!moved) return rails;
  next.splice(target, 0, moved);
  return next.map((rail, i) => ({ ...rail, order: i + 1 }));
}

function TrendingRailsPage({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ShellAccount;
  onLock?: () => void;
}) {
  const [rails, setRails] = useState<HomeRail[]>([]);
  const [saved, setSaved] = useState<string>("[]");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      const headers = await getWebAuthHeaders(token);
      const res = await fetch("/api/public/v1/zillionaire/rails", { headers, cache: "no-store" });
      const data = (await res.json()) as { rails?: HomeRail[]; message?: string };
      if (!res.ok) throw new Error(data.message || "Could not load the home page rows.");
      const sorted = [...(data.rails ?? [])]
        .sort((a, b) => a.order - b.order)
        .map((rail, i) => ({ ...rail, order: i + 1 }));
      setRails(sorted);
      setSaved(JSON.stringify(sorted));
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load the home page rows.",
      });
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = JSON.stringify(rails) !== saved;

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      const headers = await getWebAuthHeaders(token);
      const res = await fetch("/api/public/v1/zillionaire/rails", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ rails }),
      });
      const data = (await res.json()) as { rails?: HomeRail[]; message?: string };
      if (!res.ok) throw new Error(data.message || "Could not save the home page rows.");
      setSaved(JSON.stringify(rails));
      setNotice({ tone: "ok", text: "Saved. Viewers see the new home page order straight away." });
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not save the home page rows.",
      });
    } finally {
      setSaving(false);
    }
  }

  const visibleCount = rails.filter((rail) => rail.enabled).length;

  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="Trending & Rails Editor"
      subtitle="Choose which rows appear on the viewer home page and in what order"
      account={account ?? null}
      {...(onLock ? { onLock } : {})}
      activePath="/zillionaire/trending-rails"
    >
      <div className="space-y-6">
        <ConsoleWelcomeBanner
          title="Home page rows"
          subtitle={`${visibleCount} of ${rails.length} rows are showing on the home page. Move rows up or down, hide the ones you don't want, then save.`}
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
            onClick={() => setRails(JSON.parse(saved) as HomeRail[])}
            disabled={!dirty || saving}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            Undo changes
          </button>
        </div>

        {loading ? (
          <p className="text-sm text-slate-400">Loading home page rows…</p>
        ) : (
          <ol className="divide-y divide-slate-800 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/60">
            {rails.map((rail, index) => (
              <li key={rail.id} className="flex items-center gap-3 px-4 py-3">
                <span className="w-8 font-mono text-sm font-bold text-cyan-400">#{rail.order}</span>
                <div className="min-w-0 flex-1">
                  <p
                    className={
                      rail.enabled ? "font-semibold text-white" : "font-semibold text-slate-500"
                    }
                  >
                    {rail.label}
                  </p>
                  <p className="text-xs text-slate-500">
                    {rail.enabled ? "Showing" : "Hidden"} · {rail.id}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`Move ${rail.label} up`}
                  disabled={index === 0}
                  onClick={() => setRails((prev) => moveRail(prev, index, -1))}
                  className="rounded-md p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${rail.label} down`}
                  disabled={index === rails.length - 1}
                  onClick={() => setRails((prev) => moveRail(prev, index, 1))}
                  className="rounded-md p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                >
                  <ArrowDown className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setRails((prev) =>
                      prev.map((item) =>
                        item.id === rail.id ? { ...item, enabled: !item.enabled } : item,
                      ),
                    )
                  }
                  className="inline-flex w-24 items-center justify-center gap-1.5 rounded-md border border-slate-700 px-2 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                >
                  {rail.enabled ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                  {rail.enabled ? "Hide" : "Show"}
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </ConsoleShell>
  );
}
