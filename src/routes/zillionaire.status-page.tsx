import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Activity, AlertTriangle, CheckCircle, HelpCircle, RefreshCw, XCircle } from "lucide-react";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { ConsoleCard, ConsoleShell } from "@/components/ConsoleShell";
import { inputClass, useConsoleApi } from "@/lib/console-api";

export const Route = createFileRoute("/zillionaire/status-page")({
  component: StatusPageRoute,
  head: () => ({
    meta: [{ title: "System Status | Zillionaire Control Centre" }],
  }),
});

type ShellAccount = Parameters<typeof ConsoleShell>[0]["account"];
type CheckStatus = "operational" | "degraded" | "outage" | "unknown";

interface StatusData {
  checkedAt: string;
  checks: Array<{ id: string; name: string; status: CheckStatus; detail: string }>;
  queue: {
    queued: number | null;
    processing: number | null;
    failedLast24h: number | null;
    oldestQueuedMinutes: number | null;
  };
  workers: { active: number | null; lastHeartbeatAt: string | null };
  uptime30d: Record<string, { uptimePercent: number | null; samples: number }>;
  firstSampleAt: string | null;
  incidents: Array<{
    id: string;
    title: string;
    severity: "minor" | "major";
    status: "open" | "resolved";
    updates: Array<{ at: string; message: string }>;
    openedAt: string;
    resolvedAt: string | null;
  }>;
}

const LOOK: Record<CheckStatus, { label: string; cls: string; Icon: typeof CheckCircle }> = {
  operational: { label: "Working", cls: "text-emerald-400", Icon: CheckCircle },
  degraded: { label: "Problems", cls: "text-amber-400", Icon: AlertTriangle },
  outage: { label: "Down", cls: "text-red-400", Icon: XCircle },
  unknown: { label: "Not measured", cls: "text-slate-400", Icon: HelpCircle },
};

function StatusPageRoute() {
  return (
    <ConsolePageGuard
      role="zillionaire"
      module="system"
      title="System Status"
      description="Live health checks, uptime and incident notes."
    >
      {({ token, account, onLock }) => (
        <StatusPage
          token={token}
          account={account as ShellAccount}
          {...(onLock ? { onLock } : {})}
        />
      )}
    </ConsolePageGuard>
  );
}

function StatusPage({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ShellAccount;
  onLock?: () => void;
}) {
  const api = useConsoleApi<StatusData>(token, "/api/public/v1/zillionaire/status-page");
  const [form, setForm] = useState({
    title: "",
    message: "",
    severity: "minor" as "minor" | "major",
  });
  const [updateText, setUpdateText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = api.data;
  const overall: CheckStatus = !data
    ? "unknown"
    : data.checks.some((c) => c.status === "outage")
      ? "outage"
      : data.checks.some((c) => c.status === "degraded")
        ? "degraded"
        : "operational";

  const act = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await api.post(payload);
      await api.reload();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const OverallIcon = LOOK[overall].Icon;
  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="System Status"
      subtitle="Checked live from the database every time this page opens"
      account={account ?? null}
      {...(onLock ? { onLock } : {})}
      activePath="/zillionaire/status-page"
    >
      <div className="space-y-6">
        {api.error || error ? <p className="text-sm text-red-300">{api.error ?? error}</p> : null}
        <ConsoleCard
          title="Right now"
          subtitle={data ? `Checked ${new Date(data.checkedAt).toLocaleString()}` : "Checking…"}
          headerAction={
            <button
              type="button"
              onClick={() => void api.reload()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${api.loading ? "animate-spin" : ""}`} /> Check
              again
            </button>
          }
        >
          <div className={`mb-4 flex items-center gap-2 text-lg font-bold ${LOOK[overall].cls}`}>
            <OverallIcon className="h-5 w-5" />
            {overall === "operational"
              ? "Everything is working"
              : overall === "degraded"
                ? "Some parts have problems"
                : overall === "outage"
                  ? "Something is down"
                  : "Checking…"}
          </div>
          <div className="divide-y divide-white/5">
            {(data?.checks ?? []).map((check) => {
              const look = LOOK[check.status];
              const up = data?.uptime30d[check.id];
              return (
                <div
                  key={check.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="flex items-center gap-3">
                    <look.Icon className={`h-4 w-4 ${look.cls}`} />
                    <div>
                      <p className="text-sm font-semibold text-white">{check.name}</p>
                      <p className="text-xs text-slate-400">{check.detail}</p>
                    </div>
                  </div>
                  <div className="text-right text-xs">
                    <p className={look.cls}>{look.label}</p>
                    <p className="text-slate-500">
                      {up && up.uptimePercent !== null
                        ? `${up.uptimePercent}% up · ${up.samples} checks`
                        : "Uptime not measured yet"}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Uptime is the share of saved checks (one every 5 minutes) in the last 30 days where that
            part was not down
            {data?.firstSampleAt
              ? `; first saved check ${new Date(data.firstSampleAt).toLocaleDateString()}`
              : ""}
            .
          </p>
        </ConsoleCard>

        <ConsoleCard title="Video processing" subtitle="From the processing job queue">
          <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            {[
              ["Waiting", data?.queue.queued],
              ["Processing", data?.queue.processing],
              ["Failed (24h)", data?.queue.failedLast24h],
              ["Workers running", data?.workers.active],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-xl border border-white/5 p-3">
                <p className="text-xs text-slate-400">{label}</p>
                <p className="text-xl font-bold text-white">{value ?? "—"}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {data?.workers.lastHeartbeatAt
              ? `Last worker check-in ${new Date(data.workers.lastHeartbeatAt).toLocaleString()}`
              : "No worker check-in recorded"}
            {data?.queue.oldestQueuedMinutes != null
              ? ` · oldest waiting video ${data.queue.oldestQueuedMinutes} min`
              : ""}
          </p>
        </ConsoleCard>

        <ConsoleCard
          title="Incident notes"
          subtitle="Write down what went wrong and when it was fixed"
        >
          <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <input
              className={inputClass}
              placeholder="Title, e.g. Videos slow to start"
              maxLength={120}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
            <select
              className={inputClass}
              value={form.severity}
              onChange={(e) => setForm({ ...form, severity: e.target.value as "minor" | "major" })}
            >
              <option value="minor">Minor</option>
              <option value="major">Major</option>
            </select>
            <textarea
              className={`${inputClass} sm:col-span-2`}
              rows={2}
              placeholder="What is happening"
              maxLength={1000}
              value={form.message}
              onChange={(e) => setForm({ ...form, message: e.target.value })}
            />
          </div>
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              disabled={busy || !form.title.trim() || !form.message.trim()}
              onClick={async () => {
                if (await act({ action: "open", ...form }))
                  setForm({ title: "", message: "", severity: "minor" });
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              <Activity className="h-4 w-4" /> Open incident
            </button>
          </div>
          <div className="mt-4 divide-y divide-white/5">
            {(data?.incidents ?? []).length === 0 ? (
              <p className="py-3 text-sm text-slate-400">No incidents recorded.</p>
            ) : null}
            {(data?.incidents ?? []).map((inc) => (
              <div key={inc.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-white">
                    {inc.title}{" "}
                    <span
                      className={`ml-2 text-xs ${inc.status === "open" ? "text-amber-400" : "text-emerald-400"}`}
                    >
                      {inc.status === "open" ? `Open · ${inc.severity}` : "Resolved"}
                    </span>
                  </p>
                  <p className="text-xs text-slate-500">
                    {new Date(inc.openedAt).toLocaleString()}
                    {inc.resolvedAt ? ` → ${new Date(inc.resolvedAt).toLocaleString()}` : ""}
                  </p>
                </div>
                <ul className="mt-1 space-y-1">
                  {inc.updates.map((u, i) => (
                    <li key={i} className="text-xs text-slate-300">
                      <span className="text-slate-500">{new Date(u.at).toLocaleString()}:</span>{" "}
                      {u.message}
                    </li>
                  ))}
                </ul>
                {inc.status === "open" ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <input
                      className={`${inputClass} flex-1`}
                      placeholder="Add an update"
                      value={updateText[inc.id] ?? ""}
                      onChange={(e) => setUpdateText({ ...updateText, [inc.id]: e.target.value })}
                    />
                    <button
                      type="button"
                      disabled={busy || !(updateText[inc.id] ?? "").trim()}
                      onClick={async () => {
                        if (
                          await act({ action: "update", id: inc.id, message: updateText[inc.id] })
                        )
                          setUpdateText({ ...updateText, [inc.id]: "" });
                      }}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 disabled:opacity-50"
                    >
                      Add update
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void act({
                          action: "resolve",
                          id: inc.id,
                          message: (updateText[inc.id] ?? "").trim() || "Resolved.",
                        })
                      }
                      className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      Mark resolved
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </ConsoleCard>
      </div>
    </ConsoleShell>
  );
}
