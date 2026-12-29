import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Bell, Megaphone, Pencil, Plus, Trash2, X } from "lucide-react";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { ConsoleCard, ConsoleShell, ConsoleStatusBadge } from "@/components/ConsoleShell";
import { fromLocalInput, inputClass, toLocalInput, useConsoleApi } from "@/lib/console-api";

export const Route = createFileRoute("/zillionaire/announcements")({
  component: AnnouncementsRoute,
  head: () => ({
    meta: [{ title: "Announcements & Banners | Zillionaire Control Centre" }],
  }),
});

type ShellAccount = Parameters<typeof ConsoleShell>[0]["account"];

interface Announcement {
  id: string;
  title: string;
  message: string;
  targetAudience: "all" | "viewers" | "producers" | "providers";
  bannerType: "info" | "warning" | "promotion";
  active: boolean;
  live: boolean;
  ctaText: string | null;
  ctaLink: string | null;
  startDate: string;
  endDate: string | null;
  notifiedAt: string | null;
  notifiedCount: number | null;
}

type Draft = {
  id?: string;
  title: string;
  message: string;
  targetAudience: Announcement["targetAudience"];
  bannerType: Announcement["bannerType"];
  active: boolean;
  ctaText: string;
  ctaLink: string;
  start: string;
  end: string;
};

const AUDIENCE_LABEL: Record<Announcement["targetAudience"], string> = {
  all: "Everyone",
  viewers: "Viewers",
  producers: "Producers",
  providers: "Providers",
};

function AnnouncementsRoute() {
  return (
    <ConsolePageGuard
      role="zillionaire"
      module="notifications"
      title="Announcements"
      description="Website banners and inbox notices."
    >
      {({ token, account, onLock }) => (
        <AnnouncementsPage
          token={token}
          account={account as ShellAccount}
          {...(onLock ? { onLock } : {})}
        />
      )}
    </ConsolePageGuard>
  );
}

function AnnouncementsPage({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ShellAccount;
  onLock?: () => void;
}) {
  const api = useConsoleApi<{ announcements: Announcement[] }>(
    token,
    "/api/public/v1/zillionaire/announcements",
  );
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const items = api.data?.announcements ?? [];

  const run = async (payload: Record<string, unknown>, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.post<{ sent?: number; audience?: number }>(payload);
      setNotice({
        ok: true,
        text:
          payload["action"] === "notify"
            ? `Sent to ${result.sent ?? 0} of ${result.audience ?? 0} inboxes.`
            : done,
      });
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

  const save = () => {
    if (!draft) return;
    const startDate = fromLocalInput(draft.start) ?? new Date().toISOString();
    void run(
      {
        action: "save",
        ...(draft.id ? { id: draft.id } : {}),
        title: draft.title,
        message: draft.message,
        targetAudience: draft.targetAudience,
        bannerType: draft.bannerType,
        active: draft.active,
        ctaText: draft.ctaText,
        ctaLink: draft.ctaLink,
        startDate,
        endDate: fromLocalInput(draft.end),
      },
      "Announcement saved.",
    );
  };

  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="Announcements"
      subtitle="Banners on the website and notices in people's inboxes"
      account={account ?? null}
      {...(onLock ? { onLock } : {})}
      activePath="/zillionaire/announcements"
    >
      <div className="space-y-6">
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
          title="Announcements"
          subtitle="A switched-on announcement shows as a banner for its audience between its start and end dates. Producers see theirs in the producer studio, providers in the provider console."
          headerAction={
            <button
              type="button"
              onClick={() =>
                setDraft({
                  title: "",
                  message: "",
                  targetAudience: "all",
                  bannerType: "info",
                  active: true,
                  ctaText: "",
                  ctaLink: "",
                  start: toLocalInput(new Date().toISOString()),
                  end: "",
                })
              }
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              <Plus className="h-4 w-4" /> New announcement
            </button>
          }
        >
          {api.loading && items.length === 0 ? (
            <p className="text-sm text-slate-400">Loading…</p>
          ) : items.length === 0 ? (
            <p className="text-sm text-slate-400">No announcements yet.</p>
          ) : (
            <div className="divide-y divide-white/5">
              {items.map((a) => (
                <div key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Megaphone className="h-4 w-4 text-cyan-400" />
                      <span className="font-semibold text-white">{a.title}</span>
                      <ConsoleStatusBadge
                        status={a.live ? "live" : a.active ? "pending" : "inactive"}
                        label={a.live ? "Showing" : a.active ? "Scheduled" : "Off"}
                      />
                    </div>
                    <p className="mt-1 text-sm text-slate-300">{a.message}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {AUDIENCE_LABEL[a.targetAudience]} · {a.bannerType} · from{" "}
                      {new Date(a.startDate).toLocaleString()}
                      {a.endDate ? ` to ${new Date(a.endDate).toLocaleString()}` : ""}
                      {a.notifiedAt
                        ? ` · sent to ${a.notifiedCount ?? 0} inboxes ${new Date(a.notifiedAt).toLocaleDateString()}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          { action: "toggle", id: a.id, active: !a.active },
                          a.active ? "Switched off." : "Switched on.",
                        )
                      }
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                    >
                      {a.active ? "Switch off" : "Switch on"}
                    </button>
                    {!a.notifiedAt ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              `Send "${a.title}" to every ${AUDIENCE_LABEL[a.targetAudience].toLowerCase()} inbox? This can only be done once.`,
                            )
                          )
                            void run({ action: "notify", id: a.id }, "Sent.");
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                      >
                        <Bell className="h-3.5 w-3.5" /> Send to inboxes
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          id: a.id,
                          title: a.title,
                          message: a.message,
                          targetAudience: a.targetAudience,
                          bannerType: a.bannerType,
                          active: a.active,
                          ctaText: a.ctaText ?? "",
                          ctaLink: a.ctaLink ?? "",
                          start: toLocalInput(a.startDate),
                          end: toLocalInput(a.endDate),
                        })
                      }
                      aria-label="Edit"
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label="Delete"
                      onClick={() => {
                        if (window.confirm(`Delete "${a.title}"?`))
                          void run({ action: "delete", id: a.id }, "Deleted.");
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
            title={draft.id ? "Edit announcement" : "New announcement"}
            headerAction={
              <button type="button" aria-label="Close" onClick={() => setDraft(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            }
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-slate-400 sm:col-span-2">
                Title
                <input
                  className={inputClass}
                  maxLength={120}
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-400 sm:col-span-2">
                Message
                <textarea
                  className={inputClass}
                  rows={3}
                  maxLength={600}
                  value={draft.message}
                  onChange={(e) => setDraft({ ...draft, message: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-400">
                Who sees it
                <select
                  className={inputClass}
                  value={draft.targetAudience}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      targetAudience: e.target.value as Draft["targetAudience"],
                    })
                  }
                >
                  {Object.entries(AUDIENCE_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-slate-400">
                Banner style
                <select
                  className={inputClass}
                  value={draft.bannerType}
                  onChange={(e) =>
                    setDraft({ ...draft, bannerType: e.target.value as Draft["bannerType"] })
                  }
                >
                  <option value="info">Information</option>
                  <option value="warning">Warning</option>
                  <option value="promotion">Promotion</option>
                </select>
              </label>
              <label className="text-xs text-slate-400">
                Starts
                <input
                  type="datetime-local"
                  className={inputClass}
                  value={draft.start}
                  onChange={(e) => setDraft({ ...draft, start: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-400">
                Ends (optional)
                <input
                  type="datetime-local"
                  className={inputClass}
                  value={draft.end}
                  onChange={(e) => setDraft({ ...draft, end: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-400">
                Button text (optional)
                <input
                  className={inputClass}
                  maxLength={40}
                  value={draft.ctaText}
                  onChange={(e) => setDraft({ ...draft, ctaText: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-400">
                Button link (a /page or https:// address)
                <input
                  className={inputClass}
                  maxLength={500}
                  value={draft.ctaLink}
                  onChange={(e) => setDraft({ ...draft, ctaLink: e.target.value })}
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
                disabled={busy || !draft.title.trim() || !draft.message.trim()}
                onClick={save}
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
