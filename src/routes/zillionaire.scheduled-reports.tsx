import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Mail, Pencil, Plus, Send, Trash2, X } from "lucide-react";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { ConsoleCard, ConsoleShell, ConsoleStatusBadge } from "@/components/ConsoleShell";
import { inputClass, useConsoleApi } from "@/lib/console-api";

export const Route = createFileRoute("/zillionaire/scheduled-reports")({
  component: ScheduledReportsRoute,
  head: () => ({
    meta: [{ title: "Scheduled Reports | Zillionaire Control Centre" }],
  }),
});

type ShellAccount = Parameters<typeof ConsoleShell>[0]["account"];

interface Schedule {
  id: string;
  name: string;
  reportType: "platform_summary" | "status";
  frequency: "daily" | "weekly" | "monthly";
  hourUtc: number;
  recipients: string[];
  active: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastResult: string | null;
}

type Draft = Omit<Schedule, "id" | "nextRunAt" | "lastRunAt" | "lastResult" | "recipients"> & {
  id?: string;
  recipients: string;
};

const TYPE_LABEL = { platform_summary: "Platform summary", status: "System status" };
const FREQ_LABEL = {
  daily: "Every day",
  weekly: "Every Monday",
  monthly: "1st of each month",
};

function ScheduledReportsRoute() {
  return (
    <ConsolePageGuard
      role="zillionaire"
      module="reports"
      title="Scheduled Reports"
      description="Reports emailed on a schedule."
    >
      {({ token, account, onLock }) => (
        <ReportsPage
          token={token}
          account={account as ShellAccount}
          {...(onLock ? { onLock } : {})}
        />
      )}
    </ConsolePageGuard>
  );
}

function ReportsPage({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ShellAccount;
  onLock?: () => void;
}) {
  const api = useConsoleApi<{ schedules: Schedule[]; emailConfigured: boolean }>(
    token,
    "/api/public/v1/zillionaire/scheduled-reports",
  );
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const schedules = api.data?.schedules ?? [];

  const run = async (payload: Record<string, unknown>, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await api.post<{ result?: string | null }>(payload);
      setNotice({ ok: !(r.result ?? "").startsWith("Failed"), text: r.result || done });
      setDraft(null);
      await api.reload();
    } catch (reason) {
      setNotice({
        ok: false,
        text: reason instanceof Error ? reason.message : "That did not work.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="Scheduled Reports"
      subtitle="Exact platform totals, emailed on a schedule"
      account={account ?? null}
      {...(onLock ? { onLock } : {})}
      activePath="/zillionaire/scheduled-reports"
    >
      <div className="space-y-6">
        {api.data && !api.data.emailConfigured ? (
          <p className="rounded-xl border border-amber-700 bg-amber-950/50 px-4 py-3 text-sm text-amber-200">
            Email sending is not set up (Brevo key missing), so reports cannot be sent yet.
          </p>
        ) : null}
        {notice ? (
          <p
            role="status"
            className={`rounded-xl border px-4 py-3 text-sm ${notice.ok ? "border-emerald-700 bg-emerald-950/50 text-emerald-200" : "border-red-800 bg-red-950/50 text-red-200"}`}
          >
            {notice.text}
          </p>
        ) : null}
        {api.error ? <p className="text-sm text-red-300">{api.error}</p> : null}

        <ConsoleCard
          title="Schedules"
          subtitle="Times are UTC. The scheduled job checks every few minutes and sends what is due."
          headerAction={
            <button
              type="button"
              onClick={() =>
                setDraft({
                  name: "",
                  reportType: "platform_summary",
                  frequency: "weekly",
                  hourUtc: 7,
                  recipients: account?.email ?? "",
                  active: true,
                })
              }
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              <Plus className="h-4 w-4" /> New schedule
            </button>
          }
        >
          {api.loading && schedules.length === 0 ? (
            <p className="text-sm text-slate-400">Loading…</p>
          ) : schedules.length === 0 ? (
            <p className="text-sm text-slate-400">No scheduled reports yet.</p>
          ) : (
            <div className="divide-y divide-white/5">
              {schedules.map((s) => (
                <div key={s.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Mail className="h-4 w-4 text-cyan-400" />
                      <span className="font-semibold text-white">{s.name}</span>
                      <ConsoleStatusBadge
                        status={s.active ? "active" : "inactive"}
                        label={s.active ? "On" : "Off"}
                      />
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      {TYPE_LABEL[s.reportType]} · {FREQ_LABEL[s.frequency]} at{" "}
                      {String(s.hourUtc).padStart(2, "0")}:00 UTC · to {s.recipients.join(", ")}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {s.active && s.nextRunAt
                        ? `Next: ${new Date(s.nextRunAt).toLocaleString()}`
                        : "Not scheduled"}
                      {s.lastRunAt
                        ? ` · Last: ${new Date(s.lastRunAt).toLocaleString()} — ${s.lastResult ?? ""}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void run({ action: "send_now", id: s.id }, "Sent.")}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                    >
                      <Send className="h-3.5 w-3.5" /> Send now
                    </button>
                    <button
                      type="button"
                      aria-label="Edit"
                      onClick={() =>
                        setDraft({
                          id: s.id,
                          name: s.name,
                          reportType: s.reportType,
                          frequency: s.frequency,
                          hourUtc: s.hourUtc,
                          recipients: s.recipients.join(", "),
                          active: s.active,
                        })
                      }
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Delete"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Delete "${s.name}"?`))
                          void run({ action: "delete", id: s.id }, "Deleted.");
                      }}
                      className="rounded-lg border border-red-900 p-1.5 text-red-300 hover:bg-red-950"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </ConsoleCard>

        {draft ? (
          <ConsoleCard
            title={draft.id ? "Edit schedule" : "New schedule"}
            headerAction={
              <button type="button" aria-label="Close" onClick={() => setDraft(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            }
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-slate-400 sm:col-span-2">
                Name
                <input
                  className={inputClass}
                  maxLength={80}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-400">
                Report
                <select
                  className={inputClass}
                  value={draft.reportType}
                  onChange={(e) =>
                    setDraft({ ...draft, reportType: e.target.value as Draft["reportType"] })
                  }
                >
                  <option value="platform_summary">
                    Platform summary (accounts, payments, payouts, titles)
                  </option>
                  <option value="status">System status</option>
                </select>
              </label>
              <label className="text-xs text-slate-400">
                How often
                <select
                  className={inputClass}
                  value={draft.frequency}
                  onChange={(e) =>
                    setDraft({ ...draft, frequency: e.target.value as Draft["frequency"] })
                  }
                >
                  {Object.entries(FREQ_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-slate-400">
                Hour (UTC)
                <select
                  className={inputClass}
                  value={draft.hourUtc}
                  onChange={(e) => setDraft({ ...draft, hourUtc: Number(e.target.value) })}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, "0")}:00
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-slate-400">
                Email to (comma separated, up to 10)
                <input
                  className={inputClass}
                  value={draft.recipients}
                  onChange={(e) => setDraft({ ...draft, recipients: e.target.value })}
                />
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-200">
                <input
                  type="checkbox"
                  checked={draft.active}
                  onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
                />
                Switched on
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !draft.name.trim() || !draft.recipients.trim()}
                onClick={() =>
                  void run(
                    {
                      action: "save",
                      ...(draft.id ? { id: draft.id } : {}),
                      name: draft.name,
                      reportType: draft.reportType,
                      frequency: draft.frequency,
                      hourUtc: draft.hourUtc,
                      recipients: draft.recipients
                        .split(/[,\s]+/)
                        .map((r) => r.trim())
                        .filter(Boolean),
                      active: draft.active,
                    },
                    "Schedule saved.",
                  )
                }
                className="rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </ConsoleCard>
        ) : null}
      </div>
    </ConsoleShell>
  );
}
