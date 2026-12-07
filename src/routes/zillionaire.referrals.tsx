import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Users, Gift, DollarSign, Award, CheckCircle2, Clock } from "lucide-react";
import { ConsolePageGuard, type ConsoleAccount } from "@/components/ConsolePageGuard";
import {
  ConsoleShell,
  ConsoleWelcomeBanner,
  ConsoleKpiCard,
  ConsoleCard,
} from "@/components/ConsoleShell";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";
import { formatMinor } from "@/lib/money-format";

export const Route = createFileRoute("/zillionaire/referrals")({
  component: ZillionaireReferralsRoute,
  head: () => ({
    meta: [
      { title: "Referral Programme | Zillionaire Control Centre" },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

function ZillionaireReferralsRoute() {
  return (
    <ConsolePageGuard requiredRole="viewer" requiredModule="finance">
      {({ token, account, onLock }) => (
        <ReferralsInner token={token} account={account} {...(onLock ? { onLock } : {})} />
      )}
    </ConsolePageGuard>
  );
}

type ReferralSettings = {
  enabled: boolean;
  currency: string;
  referrerRewardMinor: number;
  refereeRewardMinor: number;
  minFirstTopupMinor: number;
  maxRewardsPerReferrer: number;
  claimWindowDays: number;
};

type ReferralAdminData = {
  settings: ReferralSettings;
  stats: {
    totalReferrals: number;
    pending: number;
    rewarded: number;
    activeReferrers: number;
    paidReferrerMinor: number;
    paidRefereeMinor: number;
    truncated: boolean;
  };
  topReferrers: Array<{
    uid: string;
    label: string;
    code: string;
    invited: number;
    rewarded: number;
    earnedMinor: number;
  }>;
};

const toMajor = (minor: number) => String(minor / 100);
const toMinor = (major: string) => Math.max(0, Math.round(Number(major || 0) * 100));

function ReferralsInner({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ConsoleAccount;
  onLock?: () => void;
}) {
  const [data, setData] = useState<ReferralAdminData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<ReferralSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const res = await fetch("/api/public/v1/zillionaire/referrals/", {
        headers: await getWebAuthHeaders(token),
        cache: "no-store",
      });
      const body = (await res.json().catch(() => ({}))) as ReferralAdminData & { message?: string };
      if (!res.ok) throw new Error(body.message || "Referral data could not be loaded.");
      setData(body);
      setDraft(body.settings);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Referral data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!draft) return;
    const reason = window.prompt("Reason for changing the referral programme?");
    if (!reason?.trim()) return;
    setSaving(true);
    setNotice("");
    try {
      const res = await fetch("/api/public/v1/zillionaire/referrals/", {
        method: "POST",
        headers: { ...(await getWebAuthHeaders(token)), "content-type": "application/json" },
        body: JSON.stringify({ action: "UPDATE_SETTINGS", settings: draft, reason }),
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) throw new Error(body.message || "Settings could not be saved.");
      setNotice("Referral programme saved.");
      await load();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Settings could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const currency = data?.settings.currency ?? "NGN";
  const money = (minor: number) => formatMinor(minor, currency);
  const field =
    "mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-sm text-white";

  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="Referral Programme"
      tagline="Invite codes, first top-up rewards and promoter results"
      account={account}
      activePath="/zillionaire/referrals"
      onLock={onLock}
    >
      <div className="space-y-6 p-4 sm:p-6 lg:p-8">
        <ConsoleWelcomeBanner
          icon={Users}
          badgeText="Growth & Finance"
          title="Referral Programme Management"
          description="Viewers share an invite code. Both sides earn wallet credit only after the new viewer's first qualifying paid top-up."
        />

        {loadError ? (
          <p
            role="alert"
            className="rounded-lg border border-red-900 bg-red-950/40 p-3 text-sm text-red-200"
          >
            {loadError}
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <ConsoleKpiCard
            title="Viewers referred"
            value={loading ? "…" : String(data?.stats.totalReferrals ?? 0)}
            icon={Users}
            variant="blue"
            caption={data?.stats.truncated ? "Showing the first 1,000" : "Codes claimed"}
          />
          <ConsoleKpiCard
            title="Rewarded"
            value={loading ? "…" : String(data?.stats.rewarded ?? 0)}
            icon={CheckCircle2}
            variant="green"
            caption="Completed a first top-up"
          />
          <ConsoleKpiCard
            title="Waiting for top-up"
            value={loading ? "…" : String(data?.stats.pending ?? 0)}
            icon={Clock}
            variant="gold"
            caption="No reward paid yet"
          />
          <ConsoleKpiCard
            title="Credit paid out"
            value={
              loading
                ? "…"
                : money((data?.stats.paidReferrerMinor ?? 0) + (data?.stats.paidRefereeMinor ?? 0))
            }
            icon={DollarSign}
            variant="purple"
            caption={`${data?.stats.activeReferrers ?? 0} active referrers`}
          />
        </div>

        <ConsoleCard
          title="Programme settings"
          subtitle="Changes apply to rewards paid from now on"
        >
          {draft ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className="flex items-center gap-2 text-sm text-slate-200 sm:col-span-2 lg:col-span-3">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                />
                Programme active
              </label>
              <label className="text-xs text-slate-400">
                Referrer reward ({draft.currency})
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={toMajor(draft.referrerRewardMinor)}
                  onChange={(e) =>
                    setDraft({ ...draft, referrerRewardMinor: toMinor(e.target.value) })
                  }
                  className={field}
                />
              </label>
              <label className="text-xs text-slate-400">
                New viewer bonus ({draft.currency})
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={toMajor(draft.refereeRewardMinor)}
                  onChange={(e) =>
                    setDraft({ ...draft, refereeRewardMinor: toMinor(e.target.value) })
                  }
                  className={field}
                />
              </label>
              <label className="text-xs text-slate-400">
                Minimum first top-up ({draft.currency})
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={toMajor(draft.minFirstTopupMinor)}
                  onChange={(e) =>
                    setDraft({ ...draft, minFirstTopupMinor: toMinor(e.target.value) })
                  }
                  className={field}
                />
              </label>
              <label className="text-xs text-slate-400">
                Max rewards per referrer
                <input
                  type="number"
                  min="0"
                  value={draft.maxRewardsPerReferrer}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      maxRewardsPerReferrer: Math.max(0, Math.floor(Number(e.target.value))),
                    })
                  }
                  className={field}
                />
              </label>
              <label className="text-xs text-slate-400">
                Days to add a code after joining
                <input
                  type="number"
                  min="1"
                  max="365"
                  value={draft.claimWindowDays}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      claimWindowDays: Math.min(
                        365,
                        Math.max(1, Math.floor(Number(e.target.value))),
                      ),
                    })
                  }
                  className={field}
                />
              </label>
              <div className="flex items-end gap-3 sm:col-span-2 lg:col-span-3">
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={saving}
                  className="rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Save settings"}
                </button>
                {notice ? (
                  <span role="status" className="text-xs text-slate-300">
                    {notice}
                  </span>
                ) : null}
              </div>
              <p className="text-[11px] text-slate-500 sm:col-span-2 lg:col-span-3">
                Rewards are paid in {draft.currency} wallet credit. Viewers whose wallet uses
                another currency are tracked but not paid.
              </p>
            </div>
          ) : (
            <p className="text-sm text-slate-400">
              {loading ? "Loading…" : "Settings unavailable."}
            </p>
          )}
        </ConsoleCard>

        <ConsoleCard
          title="Top referrers"
          subtitle="Viewers who have brought in the most new accounts"
        >
          {data && data.topReferrers.length > 0 ? (
            <div className="divide-y divide-white/5">
              {data.topReferrers.map((ref) => (
                <div key={ref.uid} className="flex items-center justify-between py-3">
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-white">
                      {ref.label} <span className="font-mono text-slate-500">· {ref.code}</span>
                    </p>
                    <p className="text-[10px] text-slate-400">
                      {ref.invited} joined · {ref.rewarded} topped up
                    </p>
                  </div>
                  <span className="flex items-center gap-1 font-mono text-xs font-bold text-emerald-300">
                    <Award className="h-3.5 w-3.5" />
                    {money(ref.earnedMinor)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="flex items-center gap-2 text-sm text-slate-400">
              <Gift className="h-4 w-4" />
              {loading ? "Loading…" : "No referrals yet."}
            </p>
          )}
        </ConsoleCard>
      </div>
    </ConsoleShell>
  );
}
