import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  BarChart3,
  CheckCircle2,
  Eye,
  Globe2,
  LayoutTemplate,
  Megaphone,
  MousePointerClick,
  PauseCircle,
  PlayCircle,
  Save,
  ShieldCheck,
  Smartphone,
  StopCircle,
  Trash2,
  XCircle,
} from "lucide-react";
import { ConsolePageGuard, type ConsoleAccount } from "@/components/ConsolePageGuard";
import { ConsoleShell, ConsoleWelcomeBanner } from "@/components/ConsoleShell";
import { AdRotator, type RotatorAd, type RotatorSetting } from "@/components/ads/AdRotator";
import { AdInterstitial } from "@/components/ads/AdInterstitial";
import { AdAccountsPanel } from "@/components/ads/AdAccountsPanel";
import {
  CampaignStats,
  countryName,
  STATUS_LABEL,
  STATUS_STYLE,
  type Campaign,
} from "@/components/ads/campaign-ui";
import { formatMinorCurrency } from "@/lib/format-money";
import { getActiveWebIdToken, getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/zillionaire/advertisers")({
  component: AdvertisersRoute,
  head: () => ({
    meta: [
      { title: "BQ SQWAD Ads — Advertisers | Zillionaire Control Centre" },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

type Price = { currency: string; bannerCpmMinor: number; videoCpmMinor: number; enabled: boolean };
type PriceConfig = {
  defaultPrice: Price;
  countries: Record<string, Price>;
  minViews: number;
  repeatViewCooldownSeconds: number;
  maxChargedViewsPerViewerPerDay: number;
  minDepositUsdCents: number;
  maxDurationDays: number;
  updatedAt?: string | null;
};
type Slot = "home_banner" | "web_banner" | "app_banner" | "interstitial";
type Placements = Record<Slot, RotatorSetting>;
type Totals = {
  views: number;
  impressions: number;
  clicks: number;
  byCurrency: Record<string, { heldMinor: number; spentMinor: number; refundedMinor: number }>;
  viewsByCountry: Record<string, number>;
  counts: Record<string, number>;
};

async function api(url: string, init: RequestInit = {}) {
  let token = await getActiveWebIdToken();
  if (!token) token = await restoreWebSession();
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    headers: {
      ...(await getWebAuthHeaders(token)),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: { message?: string };
  };
  if (!response.ok) throw new Error(body.error?.message ?? "The request failed.");
  return body;
}

function AdvertisersRoute() {
  return (
    <ConsolePageGuard
      requiredRole="delegate"
      requiredModule="ads"
      title="BQ SQWAD Ads"
      description="Approve advertisers, set prices per country and place website banners."
    >
      {({ account }) => <AdvertisersDashboard account={account} />}
    </ConsolePageGuard>
  );
}

const TABS = [
  { id: "review", label: "Approval queue", icon: CheckCircle2 },
  { id: "accounts", label: "Advertiser verification", icon: ShieldCheck },
  { id: "campaigns", label: "All ads & stats", icon: BarChart3 },
  { id: "prices", label: "Country prices", icon: Globe2 },
  { id: "placements", label: "Placement preview", icon: LayoutTemplate },
] as const;

function AdvertisersDashboard({ account }: { account: ConsoleAccount }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("review");
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const body = (await api("/api/public/v1/zillionaire/ads/self-serve")) as unknown as {
        campaigns: Campaign[];
        totals: Totals;
      };
      setCampaigns(body.campaigns);
      setTotals(body.totals);
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const pending = campaigns.filter((c) => c.status === "PENDING_REVIEW");
  const running = campaigns.filter((c) => c.status === "ACTIVE").length;

  return (
    <ConsoleShell
      account={account}
      activePath="/zillionaire/advertisers"
      consoleType="zillionaire"
      title="BQ SQWAD Ads"
      tagline="Advertisers, approvals, country prices and banner placement"
    >
      <div className="space-y-6 pb-12">
        <ConsoleWelcomeBanner
          title="Self-serve advertising"
          description="Advertisers open an ads account at /advertise, verify their business and fund it with Paystack. Nothing shows until you verify the advertiser and approve the ad. Ads show to everyone (signed in or not) unless you narrow the audience. Each view is charged at the viewer's country price; ads disappear when their views or days run out, and unused money returns to the ads account."
        />

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {[
            { label: "Waiting for approval", value: pending.length, icon: CheckCircle2 },
            { label: "Running now", value: running, icon: PlayCircle },
            { label: "Paid views", value: totals?.views ?? 0, icon: Eye },
            { label: "Impressions", value: totals?.impressions ?? 0, icon: BarChart3 },
            { label: "Taps", value: totals?.clicks ?? 0, icon: MousePointerClick },
          ].map(({ label, value, icon: Icon }) => (
            <div key={label} className="rounded-2xl border border-border bg-card p-4">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Icon size={14} /> {label}
              </p>
              <p className="mt-1 text-2xl font-black">{value.toLocaleString()}</p>
            </div>
          ))}
        </div>
        {totals && Object.keys(totals.byCurrency).length > 0 && (
          <div className="flex flex-wrap gap-3 text-sm">
            {Object.entries(totals.byCurrency).map(([currency, money]) => (
              <div key={currency} className="rounded-2xl border border-border bg-card px-4 py-3">
                <span className="text-muted-foreground">Earned ({currency}): </span>
                <span className="font-bold">{formatMinorCurrency(money.spentMinor, currency)}</span>
                <span className="ml-3 text-xs text-muted-foreground">
                  held {formatMinorCurrency(money.heldMinor, currency)} · refunded{" "}
                  {formatMinorCurrency(money.refundedMinor, currency)}
                </span>
              </div>
            ))}
          </div>
        )}

        {notice && (
          <div
            role="status"
            className={`rounded-2xl border p-3 text-sm ${notice.kind === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-red-300 bg-red-50 text-red-700"}`}
          >
            {notice.text}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex min-h-10 items-center gap-2 rounded-xl border px-4 text-sm font-semibold ${tab === id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card"}`}
            >
              <Icon size={16} /> {label}
              {id === "review" && pending.length > 0 && (
                <span className="rounded-full bg-amber-400 px-1.5 text-xs text-black">
                  {pending.length}
                </span>
              )}
            </button>
          ))}
        </div>

        {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!loading && tab === "review" && (
          <CampaignCards
            campaigns={pending}
            empty="No ads are waiting for approval."
            onDone={async (text) => {
              setNotice({ kind: "ok", text });
              await load();
            }}
            onError={(text) => setNotice({ kind: "error", text })}
          />
        )}
        {!loading && tab === "campaigns" && (
          <>
            {totals && Object.keys(totals.viewsByCountry).length > 0 && (
              <div className="rounded-2xl border border-border bg-card p-4">
                <h3 className="text-sm font-bold">Paid views by country</h3>
                <div className="mt-2 flex flex-wrap gap-2 text-xs">
                  {Object.entries(totals.viewsByCountry)
                    .sort((a, b) => b[1] - a[1])
                    .map(([code, views]) => (
                      <span key={code} className="rounded-full bg-muted px-3 py-1">
                        {countryName(code)}: <strong>{views.toLocaleString()}</strong>
                      </span>
                    ))}
                </div>
              </div>
            )}
            <CampaignCards
              campaigns={campaigns.filter((c) => c.status !== "PENDING_REVIEW")}
              empty="No approved, stopped or finished ads yet."
              onDone={async (text) => {
                setNotice({ kind: "ok", text });
                await load();
              }}
              onError={(text) => setNotice({ kind: "error", text })}
            />
          </>
        )}
        {tab === "accounts" && (
          <AdAccountsPanel
            onDone={(text) => setNotice({ kind: "ok", text })}
            onError={(text) => setNotice({ kind: "error", text })}
          />
        )}
        {tab === "prices" && (
          <PricesEditor
            onSaved={(text) => setNotice({ kind: "ok", text })}
            onError={(text) => setNotice({ kind: "error", text })}
          />
        )}
        {tab === "placements" && (
          <PlacementEditor
            campaigns={campaigns}
            onSaved={(text) => setNotice({ kind: "ok", text })}
            onError={(text) => setNotice({ kind: "error", text })}
          />
        )}
      </div>
    </ConsoleShell>
  );
}

function LinkLine({ label, url }: { label: string; url: string | null }) {
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="block truncate text-xs text-primary underline"
    >
      {label}: {url}
    </a>
  );
}

function CampaignCards({
  campaigns,
  empty,
  onDone,
  onError,
}: {
  campaigns: Campaign[];
  empty: string;
  onDone: (text: string) => Promise<void>;
  onError: (text: string) => void;
}) {
  if (campaigns.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
        {empty}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {campaigns.map((campaign) => (
        <CampaignCard key={campaign.id} campaign={campaign} onDone={onDone} onError={onError} />
      ))}
    </div>
  );
}

const AUDIENCE_LABEL = {
  everyone: "Everyone (signed in and signed out)",
  signed_in: "Only signed-in viewers",
  signed_out: "Only signed-out visitors",
} as const;

function AudienceAndDays({
  audience,
  setAudience,
  days,
  setDays,
}: {
  audience: keyof typeof AUDIENCE_LABEL;
  setAudience: (a: keyof typeof AUDIENCE_LABEL) => void;
  days: number;
  setDays: (d: number) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm font-semibold">
        Who sees this ad
        <select
          value={audience}
          onChange={(e) => setAudience(e.target.value as keyof typeof AUDIENCE_LABEL)}
          className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-2 text-sm font-normal"
        >
          {Object.entries(AUDIENCE_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm font-semibold">
        Runs for (days from approval)
        <input
          type="number"
          min={1}
          max={365}
          value={days}
          onChange={(e) => setDays(Math.max(1, Math.round(Number(e.target.value)) || 1))}
          className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-2 text-sm font-normal"
        />
      </label>
    </div>
  );
}

function CampaignCard({
  campaign,
  onDone,
  onError,
}: {
  campaign: Campaign;
  onDone: (text: string) => Promise<void>;
  onError: (text: string) => void;
}) {
  const [note, setNote] = useState(campaign.reviewNote ?? "");
  const [countries, setCountries] = useState<string[]>(campaign.territoryCodes);
  const [addCode, setAddCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [audience, setAudience] = useState<NonNullable<Campaign["audience"]>>(
    campaign.audience ?? "everyone",
  );
  const [paused, setPaused] = useState<string[]>(campaign.pausedCountries ?? []);
  const [days, setDays] = useState<number>(
    (campaign as Campaign & { durationDays?: number }).durationDays ?? 30,
  );
  const worldwide = campaign.territoryCodes.length === 0;
  const shownCountries = campaign.territoryCodes.length
    ? campaign.territoryCodes
    : Object.keys(campaign.viewsByCountry).filter((c) => c !== "ZZ");

  const act = async (action: "approve" | "reject" | "pause" | "resume" | "stop" | "update") => {
    if (
      action === "stop" &&
      !window.confirm("Stop this ad? It disappears and the unused budget is refunded.")
    )
      return;
    setBusy(true);
    try {
      await api(
        `/api/public/v1/zillionaire/ads/self-serve/${encodeURIComponent(campaign.id)}/review`,
        {
          method: "POST",
          body: JSON.stringify({
            action,
            note: note.trim() || null,
            ...(action === "approve" ? { territoryCodes: countries } : {}),
            ...(action === "approve" || action === "update"
              ? { audience, durationDays: days }
              : {}),
            ...(action === "update" ? { pausedCountries: paused } : {}),
          }),
        },
      );
      await onDone(
        {
          approve: `“${campaign.title}” is approved and now showing.`,
          reject: `“${campaign.title}” was rejected and the budget refunded.`,
          pause: `“${campaign.title}” is paused.`,
          resume: `“${campaign.title}” is running again.`,
          stop: `“${campaign.title}” was stopped and the unused budget refunded.`,
          update: `“${campaign.title}” settings saved.`,
        }[action],
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="w-full lg:w-72">
          <img
            src={campaign.creativeUrl}
            alt={campaign.title}
            className="h-24 w-full rounded-xl object-cover"
            referrerPolicy="no-referrer"
          />
          {campaign.videoUrl && (
            <video
              src={campaign.videoUrl}
              controls
              muted
              className="mt-2 w-full rounded-xl"
              preload="metadata"
            />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-bold">{campaign.title}</h3>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_STYLE[campaign.status] ?? ""}`}
            >
              {STATUS_LABEL[campaign.status] ?? campaign.status}
            </span>
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs capitalize">
              {campaign.format}
            </span>
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs">{campaign.category}</span>
          </div>
          <p className="text-sm">
            {campaign.advertiserName} ·{" "}
            <span className="text-muted-foreground">{campaign.advertiserEmail}</span>
          </p>
          <p className="text-xs text-muted-foreground">
            {campaign.viewsTarget.toLocaleString()} views · held{" "}
            {formatMinorCurrency(campaign.budgetHeldMinor, campaign.currency)} ·{" "}
            {campaign.platforms.join(" & ")} · {campaign.placements.join(", ")}
          </p>
          <LinkLine label="Tap goes to" url={campaign.clickUrl} />
          <LinkLine label="Privacy policy" url={campaign.privacyPolicyUrl} />
          <LinkLine label="Terms" url={campaign.termsUrl} />
          <LinkLine label="ARCON certificate" url={campaign.arconCertificateUrl} />
          {campaign.arconCertificateNumber && (
            <p className="text-xs">
              ARCON certificate number: <strong>{campaign.arconCertificateNumber}</strong>
            </p>
          )}
          {campaign.assetId && (
            <p className="text-xs">
              Promotes title:{" "}
              <a
                className="text-primary underline"
                href={`/content/${campaign.assetId}`}
                target="_blank"
                rel="noreferrer"
              >
                {campaign.assetId}
              </a>
            </p>
          )}
          {campaign.endsAt && (
            <p className="text-xs text-muted-foreground">
              Ends {new Date(campaign.endsAt).toLocaleString()}
            </p>
          )}
          {campaign.excludedTerritoryCodes.length > 0 && (
            <p className="text-xs text-amber-700">
              No ARCON certificate — never shown in{" "}
              {campaign.excludedTerritoryCodes.map(countryName).join(", ")}.
            </p>
          )}
        </div>
      </div>

      {campaign.status === "PENDING_REVIEW" && (
        <div className="mt-4 space-y-3 rounded-xl bg-muted/50 p-4">
          <p className="text-sm font-semibold">
            Countries to show in{" "}
            {worldwide
              ? "(paid for every country — leave empty to show everywhere)"
              : "(only countries the advertiser paid for)"}
          </p>
          <div className="flex flex-wrap gap-2">
            {(worldwide ? countries : campaign.territoryCodes).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() =>
                  setCountries((current) =>
                    current.includes(code) ? current.filter((c) => c !== code) : [...current, code],
                  )
                }
                className={`rounded-full border px-3 py-1 text-xs font-bold ${countries.includes(code) ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
              >
                {countryName(code)}
              </button>
            ))}
            {worldwide && (
              <span className="flex gap-1">
                <input
                  value={addCode}
                  onChange={(e) => setAddCode(e.target.value.toUpperCase())}
                  maxLength={2}
                  placeholder="Code"
                  className="w-16 rounded-lg border border-border bg-background px-2 text-xs uppercase"
                  aria-label="Add a country code"
                />
                <button
                  type="button"
                  className="rounded-lg border border-border px-2 text-xs"
                  onClick={() => {
                    if (/^[A-Z]{2}$/.test(addCode) && !countries.includes(addCode))
                      setCountries([...countries, addCode]);
                    setAddCode("");
                  }}
                >
                  Add
                </button>
              </span>
            )}
          </div>
          <AudienceAndDays
            audience={audience}
            setAudience={setAudience}
            days={days}
            setDays={setDays}
          />
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder="Note to the advertiser (required to reject)"
            className="w-full rounded-xl border border-border bg-background p-2 text-sm"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || (!worldwide && countries.length === 0)}
              onClick={() => void act("approve")}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-bold text-white disabled:opacity-50"
            >
              <CheckCircle2 size={16} /> Approve
            </button>
            <button
              type="button"
              disabled={busy || note.trim().length < 3}
              onClick={() => void act("reject")}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-red-300 px-4 text-sm font-bold text-red-600 disabled:opacity-50"
            >
              <XCircle size={16} /> Reject & refund
            </button>
          </div>
        </div>
      )}

      {campaign.status !== "PENDING_REVIEW" && (
        <div className="mt-4 space-y-3">
          <CampaignStats campaign={campaign} />
          {(campaign.status === "ACTIVE" || campaign.status === "PAUSED") && (
            <div className="space-y-3 rounded-xl bg-muted/50 p-4">
              <AudienceAndDays
                audience={audience}
                setAudience={setAudience}
                days={days}
                setDays={setDays}
              />
              {shownCountries.length > 0 && (
                <div>
                  <p className="text-sm font-semibold">
                    Show in these countries (tap to switch a country off or on)
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {shownCountries.map((code) => {
                      const off = paused.includes(code);
                      return (
                        <button
                          key={code}
                          type="button"
                          onClick={() =>
                            setPaused(off ? paused.filter((c) => c !== code) : [...paused, code])
                          }
                          className={`rounded-full border px-3 py-1 text-xs font-bold ${off ? "border-border text-muted-foreground line-through" : "border-emerald-600 bg-emerald-600 text-white"}`}
                        >
                          {countryName(code)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("update")}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50"
              >
                <Save size={16} /> Save audience, countries and days
              </button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {campaign.status === "ACTIVE" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("pause")}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold"
              >
                <PauseCircle size={16} /> Pause
              </button>
            )}
            {campaign.status === "PAUSED" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("resume")}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold"
              >
                <PlayCircle size={16} /> Resume
              </button>
            )}
            {(campaign.status === "ACTIVE" || campaign.status === "PAUSED") && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("stop")}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-red-300 px-4 text-sm font-semibold text-red-600"
              >
                <StopCircle size={16} /> Stop & refund
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

const numberInput = "w-28 rounded-lg border border-border bg-background px-2 py-1.5 text-sm";

function PricesEditor({
  onSaved,
  onError,
}: {
  onSaved: (t: string) => void;
  onError: (t: string) => void;
}) {
  const [config, setConfig] = useState<PriceConfig | null>(null);
  const [newCode, setNewCode] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void api("/api/public/v1/zillionaire/ads/country-prices")
      .then((body) => setConfig((body as unknown as { prices: PriceConfig }).prices))
      .catch((error: Error) => onError(error.message));
  }, [onError]);
  if (!config) return <p className="text-sm text-muted-foreground">Loading prices…</p>;

  const update = (code: string | null, patch: Partial<Price>) =>
    setConfig((current) =>
      !current
        ? current
        : code === null
          ? { ...current, defaultPrice: { ...current.defaultPrice, ...patch } }
          : {
              ...current,
              countries: {
                ...current.countries,
                [code]: { ...current.countries[code]!, ...patch },
              },
            },
    );
  const row = (code: string | null, price: Price) => (
    <tr key={code ?? "default"} className="border-t border-border">
      <td className="py-2 pr-3 text-sm font-medium">
        {code ? `${countryName(code)} (${code})` : "All other countries"}
      </td>
      <td className="py-2 pr-3">
        <label className="flex items-center gap-1 text-xs">
          <input
            type="checkbox"
            checked={price.enabled !== false}
            onChange={(e) => update(code, { enabled: e.target.checked })}
          />
          {price.enabled !== false ? "On" : "Off"}
        </label>
      </td>
      <td className="py-2 pr-3">
        <input
          className="w-20 rounded-lg border border-border bg-background px-2 py-1.5 text-sm uppercase"
          maxLength={3}
          value={price.currency}
          onChange={(e) => update(code, { currency: e.target.value.toUpperCase() })}
          aria-label="Currency"
        />
      </td>
      <td className="py-2 pr-3">
        <input
          type="number"
          min={0}
          step="0.01"
          className={numberInput}
          value={price.bannerCpmMinor / 100}
          onChange={(e) =>
            update(code, { bannerCpmMinor: Math.round(Number(e.target.value) * 100) })
          }
          aria-label="Banner price per 1,000 views"
        />
      </td>
      <td className="py-2 pr-3">
        <input
          type="number"
          min={0}
          step="0.01"
          className={numberInput}
          value={price.videoCpmMinor / 100}
          onChange={(e) =>
            update(code, { videoCpmMinor: Math.round(Number(e.target.value) * 100) })
          }
          aria-label="Video price per 1,000 views"
        />
      </td>
      <td className="py-2 text-right text-xs text-muted-foreground">
        {formatMinorCurrency(Math.round(price.bannerCpmMinor / 1000), price.currency)} / banner view
      </td>
      <td className="py-2 pl-2">
        {code && (
          <button
            type="button"
            aria-label={`Remove ${code}`}
            onClick={() =>
              setConfig((current) => {
                if (!current) return current;
                const countries = { ...current.countries };
                delete countries[code];
                return { ...current, countries };
              })
            }
            className="rounded-lg p-1 text-red-600 hover:bg-red-50"
          >
            <Trash2 size={14} />
          </button>
        )}
      </td>
    </tr>
  );

  const save = async () => {
    setSaving(true);
    try {
      const body = await api("/api/public/v1/zillionaire/ads/country-prices", {
        method: "PUT",
        body: JSON.stringify({
          defaultPrice: config.defaultPrice,
          countries: config.countries,
          minViews: config.minViews,
          repeatViewCooldownSeconds: config.repeatViewCooldownSeconds,
          maxChargedViewsPerViewerPerDay: config.maxChargedViewsPerViewerPerDay,
          minDepositUsdCents: config.minDepositUsdCents,
          maxDurationDays: config.maxDurationDays,
        }),
      });
      setConfig((body as unknown as { prices: PriceConfig }).prices);
      onSaved(
        "Country prices saved. New ads use them; ads already placed keep the price they were bought at.",
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4 rounded-2xl border border-border bg-card p-5">
      <p className="text-sm text-muted-foreground">
        Prices are per 1,000 views in major units (₦, $, £ …). Each view is charged at the viewer's
        country price. Advertisers see every price converted into their own currency. Switch a
        country off to stop all ads there (and stop advertisers choosing it); switch it on again any
        time.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-2">Country</th>
              <th className="py-2">Ads on</th>
              <th className="py-2">Currency</th>
              <th className="py-2">Banner / 1,000</th>
              <th className="py-2">Video / 1,000</th>
              <th className="py-2 text-right">Per view</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {Object.entries(config.countries)
              .sort((a, b) => countryName(a[0]).localeCompare(countryName(b[0])))
              .map(([code, price]) => row(code, price))}
            {row(null, config.defaultPrice)}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <input
          value={newCode}
          onChange={(e) => setNewCode(e.target.value.toUpperCase())}
          maxLength={2}
          placeholder="Country code e.g. FR"
          className="w-44 rounded-lg border border-border bg-background px-3 py-2 text-sm uppercase"
          aria-label="New country code"
        />
        <button
          type="button"
          className="rounded-lg border border-border px-3 py-2 text-sm font-semibold"
          onClick={() => {
            if (/^[A-Z]{2}$/.test(newCode) && !config.countries[newCode]) {
              setConfig({
                ...config,
                countries: {
                  ...config.countries,
                  [newCode]: { ...config.defaultPrice, enabled: true },
                },
              });
            }
            setNewCode("");
          }}
        >
          Add country
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-sm">
          Smallest deposit (US$, shown in each advertiser's currency)
          <input
            type="number"
            min={0.01}
            step="0.01"
            className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-1.5"
            value={config.minDepositUsdCents / 100}
            onChange={(e) =>
              setConfig({
                ...config,
                minDepositUsdCents: Math.max(1, Math.round(Number(e.target.value) * 100)),
              })
            }
          />
        </label>
        <label className="text-sm">
          Longest an ad can run (days)
          <input
            type="number"
            min={1}
            max={365}
            className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-1.5"
            value={config.maxDurationDays}
            onChange={(e) =>
              setConfig({ ...config, maxDurationDays: Math.max(1, Number(e.target.value) || 1) })
            }
          />
        </label>
        <label className="text-sm">
          Smallest campaign (views)
          <input
            type="number"
            min={100}
            className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-1.5"
            value={config.minViews}
            onChange={(e) => setConfig({ ...config, minViews: Number(e.target.value) || 100 })}
          />
        </label>
        <label className="text-sm">
          Count the same viewer again after (minutes)
          <input
            type="number"
            min={0}
            className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-1.5"
            value={Math.round(config.repeatViewCooldownSeconds / 60)}
            onChange={(e) =>
              setConfig({
                ...config,
                repeatViewCooldownSeconds: (Number(e.target.value) || 0) * 60,
              })
            }
          />
        </label>
        <label className="text-sm">
          Most paid views per viewer per day
          <input
            type="number"
            min={1}
            max={100}
            className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-1.5"
            value={config.maxChargedViewsPerViewerPerDay}
            onChange={(e) =>
              setConfig({ ...config, maxChargedViewsPerViewerPerDay: Number(e.target.value) || 1 })
            }
          />
        </label>
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={() => void save()}
        className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground disabled:opacity-50"
      >
        <Save size={16} /> {saving ? "Saving…" : "Save prices"}
      </button>
    </div>
  );
}

function PlacementEditor({
  campaigns,
  onSaved,
  onError,
}: {
  campaigns: Campaign[];
  onSaved: (t: string) => void;
  onError: (t: string) => void;
}) {
  const [placements, setPlacements] = useState<Placements | null>(null);
  const [slot, setSlot] = useState<Slot>("home_banner");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void api("/api/public/v1/zillionaire/ads/placements")
      .then((body) => setPlacements((body as unknown as { placements: Placements }).placements))
      .catch((error: Error) => onError(error.message));
  }, [onError]);

  const previewAds: RotatorAd[] = useMemo(() => {
    const live: RotatorAd[] = campaigns
      .filter(
        (c) =>
          c.placements.includes(slot) && (c.status === "ACTIVE" || c.status === "PENDING_REVIEW"),
      )
      .map((c) => ({
        id: c.id,
        format: c.format,
        title: c.title,
        advertiserName: c.advertiserName,
        creativeUrl: c.creativeUrl,
        videoUrl: c.videoUrl,
        durationSeconds: 15,
        clickUrl: c.clickUrl,
        assetId: c.assetId ?? null,
        viewToken: null,
      }));
    return live.length
      ? live
      : [
          {
            id: "sample",
            format: "banner" as const,
            videoUrl: null,
            durationSeconds: 15,
            assetId: null,
            viewToken: null,
            title: "Sample ad",
            advertiserName: "Your advertiser",
            creativeUrl:
              "data:image/svg+xml;utf8," +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="300"><rect width="100%" height="100%" fill="#1d4ed8"/><text x="50%" y="50%" fill="#fff" font-family="sans-serif" font-size="48" text-anchor="middle" dominant-baseline="middle">Sample ad 1200 x 300</text></svg>',
              ),
            clickUrl: null,
          },
        ];
  }, [campaigns, slot]);
  const [showPopup, setShowPopup] = useState(false);

  if (!placements) return <p className="text-sm text-muted-foreground">Loading placements…</p>;
  const setting = placements[slot];
  const set = (patch: Partial<RotatorSetting>) =>
    setPlacements({ ...placements, [slot]: { ...setting, ...patch } });
  const preview = { setting, ads: previewAds.slice(0, setting.maxAdsInRotation) };

  const save = async () => {
    setSaving(true);
    try {
      const body = await api("/api/public/v1/zillionaire/ads/placements", {
        method: "PUT",
        body: JSON.stringify(placements),
      });
      setPlacements((body as unknown as { placements: Placements }).placements);
      onSaved("Placement saved. The website and app show the change within a minute.");
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const mockBlock = (label: string) => (
    <div className="rounded-xl border border-dashed border-border bg-muted/40 p-4 text-center text-xs text-muted-foreground">
      {label}
    </div>
  );

  return (
    <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
      <div className="space-y-4 rounded-2xl border border-border bg-card p-5">
        <div className="grid grid-cols-2 gap-2">
          {(["home_banner", "web_banner", "app_banner", "interstitial"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setSlot(value)}
              className={`rounded-xl border px-2 py-2 text-xs font-bold ${slot === value ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
            >
              {
                {
                  home_banner: "Website home",
                  web_banner: "Movies / series / live TV",
                  app_banner: "Android app home",
                  interstitial: "Pop-up (web + app)",
                }[value]
              }
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={setting.enabled}
            onChange={(e) => set({ enabled: e.target.checked })}
          />{" "}
          Show banners here
        </label>
        <div>
          <p className="text-sm font-semibold">Position on the page</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {(["top", "middle", "bottom"] as const).map((anchor) => (
              <button
                key={anchor}
                type="button"
                onClick={() => set({ anchor })}
                className={`rounded-lg border px-2 py-2 text-xs font-bold capitalize ${setting.anchor === anchor ? "border-primary bg-primary/10 text-primary" : "border-border"}`}
              >
                {anchor}
              </button>
            ))}
          </div>
        </div>
        <div>
          <p className="text-sm font-semibold">Banner size</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {(["compact", "standard", "large"] as const).map((size) => (
              <button
                key={size}
                type="button"
                onClick={() => set({ size })}
                className={`rounded-lg border px-2 py-2 text-xs font-bold capitalize ${setting.size === size ? "border-primary bg-primary/10 text-primary" : "border-border"}`}
              >
                {size}
              </button>
            ))}
          </div>
        </div>
        <label className="block text-sm">
          Change ad every {setting.rotateSeconds} seconds
          <input
            type="range"
            min={3}
            max={30}
            value={setting.rotateSeconds}
            onChange={(e) => set({ rotateSeconds: Number(e.target.value) })}
            className="mt-1 w-full"
          />
        </label>
        <label className="block text-sm">
          Ads in rotation: {setting.maxAdsInRotation}
          <input
            type="range"
            min={1}
            max={20}
            value={setting.maxAdsInRotation}
            onChange={(e) => set({ maxAdsInRotation: Number(e.target.value) })}
            className="mt-1 w-full"
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={setting.showSponsoredLabel}
            onChange={(e) => set({ showSponsoredLabel: e.target.checked })}
          />{" "}
          Show “Sponsored” label
        </label>
        {slot === "interstitial" && (
          <>
            <label className="block text-sm">
              Show the pop-up at most every {setting.frequencyMinutes} minutes per viewer
              <input
                type="range"
                min={1}
                max={240}
                value={setting.frequencyMinutes}
                onChange={(e) => set({ frequencyMinutes: Number(e.target.value) })}
                className="mt-1 w-full"
              />
            </label>
            <label className="block text-sm">
              Viewer can close it after {setting.closeAfterSeconds} seconds
              <input
                type="range"
                min={0}
                max={30}
                value={setting.closeAfterSeconds}
                onChange={(e) => set({ closeAfterSeconds: Number(e.target.value) })}
                className="mt-1 w-full"
              />
            </label>
          </>
        )}
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary text-sm font-bold text-primary-foreground disabled:opacity-50"
        >
          <Save size={16} /> {saving ? "Saving…" : "Save placement"}
        </button>
      </div>

      <div className="rounded-2xl border border-border bg-background p-4">
        <p className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Megaphone size={14} /> Live preview —{" "}
          {
            {
              home_banner: "website home page",
              web_banner: "movies page",
              app_banner: "Android app home",
              interstitial: "pop-up",
            }[slot]
          }
        </p>
        {slot === "interstitial" && (
          <div className="space-y-3">
            {mockBlock("Any viewer page — the pop-up appears in the middle of the screen")}
            <button
              type="button"
              onClick={() => setShowPopup(true)}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold"
            >
              <Eye size={16} /> Preview the pop-up
            </button>
            {showPopup && previewAds[0] && (
              <AdInterstitial
                preview={{ setting, ad: previewAds[0] }}
                onClosePreview={() => setShowPopup(false)}
              />
            )}
          </div>
        )}
        {slot === "app_banner" && (
          <div className="mx-auto w-[300px] space-y-3 rounded-[2rem] border-4 border-foreground/20 bg-background p-3">
            <p className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <Smartphone size={12} /> BQ SQWAD TV app
            </p>
            {setting.anchor === "top" && setting.enabled && (
              <AppBannerPreview ad={previewAds[0]} setting={setting} />
            )}
            {mockBlock("Welcome banner")}
            {setting.anchor === "middle" && setting.enabled && (
              <AppBannerPreview ad={previewAds[0]} setting={setting} />
            )}
            {mockBlock("Rows of titles")}
            {setting.anchor === "bottom" && setting.enabled && (
              <AppBannerPreview ad={previewAds[0]} setting={setting} />
            )}
          </div>
        )}
        <div
          className={`space-y-4 ${slot === "home_banner" || slot === "web_banner" ? "" : "hidden"}`}
        >
          <AdRotator
            slot={slot === "web_banner" ? "web_banner" : "home_banner"}
            anchor="top"
            preview={preview}
          />
          {mockBlock(
            slot === "home_banner" ? "Welcome banner and quick links" : "Page title and filters",
          )}
          {mockBlock("Row of titles")}
          <AdRotator
            slot={slot === "web_banner" ? "web_banner" : "home_banner"}
            anchor="middle"
            preview={preview}
          />
          {mockBlock("New on BQ SQWAD TV")}
          {mockBlock("More rows")}
          <AdRotator
            slot={slot === "web_banner" ? "web_banner" : "home_banner"}
            anchor="bottom"
            preview={preview}
          />
          {mockBlock("Footer")}
          {!setting.enabled && (
            <p className="text-center text-sm text-muted-foreground">
              Banners are switched off for this page.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function AppBannerPreview({ ad, setting }: { ad: RotatorAd | undefined; setting: RotatorSetting }) {
  if (!ad) return null;
  const height = { compact: "h-14", standard: "h-20", large: "h-28" }[setting.size];
  return (
    <div className={`relative overflow-hidden rounded-xl ${height}`}>
      <img src={ad.creativeUrl} alt="" className="h-full w-full object-cover" />
      {setting.showSponsoredLabel && (
        <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[9px] font-bold uppercase text-white">
          Sponsored
        </span>
      )}
    </div>
  );
}
