import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  Check,
  Copy,
  Film,
  Image as ImageIcon,
  Megaphone,
  Share2,
  StopCircle,
  Wallet,
} from "lucide-react";
import { TRAILER_ACCEPT, uploadTitleTrailer } from "@/lib/trailer-upload";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { ConsoleShell } from "@/components/ConsoleShell";
import { AdFileUpload } from "@/components/ads/AdFileUpload";
import { AD_CTA_OPTIONS, type AdCta } from "@/lib/ad-cta";
import {
  CampaignStats,
  countryName,
  STATUS_LABEL,
  STATUS_STYLE,
  type Campaign,
} from "@/components/ads/campaign-ui";
import { formatMinorCurrency } from "@/lib/format-money";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/producer/promote")({
  component: ProducerPromoteRoute,
  head: () => ({
    meta: [
      { title: "Promote your titles | BQ SQWAD TV Producer" },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

type Title = {
  id: string;
  assetId: string;
  title: string;
  posterUrl: string | null;
  status: string;
  type?: string;
  /** True when the producer uploaded a free trailer with this title. */
  hasTrailer?: boolean;
};
type Account = { status: string; currency: string; balanceMinor: number };
type CountryRow = { enabled: boolean; bannerPer1000Minor: number | null };
type Prices = {
  currency: string;
  countries: Record<string, CountryRow>;
  otherCountries: CountryRow;
  minViews: number;
  maxDurationDays: number;
  minDepositMinor: number | null;
};
type Quote = {
  currency: string;
  holdMinor: number;
  balanceMinor: number;
  enoughBalance: boolean;
  shortMinor: number;
};

const input =
  "w-full min-h-11 rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30";
const digitsFor = (currency: string) => {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
};

function ProducerPromoteRoute() {
  return (
    <ConsolePageGuard role="producer">
      {({ token, account, onLock }) => (
        <ConsoleShell
          consoleType="producer"
          title="Promote your titles"
          tagline="Share links for every title, and paid promotion across BQ SQWAD TV on the web and the app."
          activePath="/producer/promote"
          account={{ email: account.email, isOwner: account.isOwner, modules: account.modules }}
          onLock={onLock}
        >
          <PromoteBody token={token} />
        </ConsoleShell>
      )}
    </ConsolePageGuard>
  );
}

function PromoteBody({ token }: { token: string }) {
  const api = useCallback(
    async (url: string, init: RequestInit = {}) => {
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
      if (!response.ok) throw new Error(body.error?.message ?? "Something went wrong.");
      return body;
    },
    [token],
  );
  const [titles, setTitles] = useState<Title[]>([]);
  const [account, setAccount] = useState<Account | null>(null);
  const [prices, setPrices] = useState<Prices | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [selected, setSelected] = useState<Title | null>(null);
  const [deposit, setDeposit] = useState("");

  const load = useCallback(async () => {
    try {
      const [uploads, acct, price, list] = await Promise.all([
        api("/api/public/v1/producer/uploads/"),
        api("/api/public/v1/advertise/account"),
        api("/api/public/v1/advertise/prices"),
        api("/api/public/v1/advertise/campaigns"),
      ]);
      setTitles(((uploads["titles"] as Title[]) ?? []).filter((t) => t.status === "approved"));
      setAccount((acct["account"] as Account | null) ?? null);
      setPrices(price as unknown as Prices);
      setCampaigns(((list["campaigns"] as Campaign[]) ?? []).filter((c) => c.format === "promo"));
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    }
  }, [api]);

  useEffect(() => {
    const reference = new URLSearchParams(window.location.search).get("deposit");
    void (async () => {
      if (reference && /^[A-Za-z0-9_-]{8,100}$/.test(reference)) {
        try {
          await api("/api/public/v1/payments/paystack/verify", {
            method: "POST",
            body: JSON.stringify({ reference }),
          });
          setNotice({ kind: "ok", text: "Deposit received. It is now in your ads account." });
        } catch (error) {
          setNotice({ kind: "error", text: (error as Error).message });
        }
        window.history.replaceState(null, "", "/producer/promote");
      }
      await load();
    })();
  }, [api, load]);
  useEffect(() => {
    const timer = window.setInterval(() => void load(), 20_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const shareLink = (t: Title) =>
    `${window.location.origin}/content/${encodeURIComponent(t.assetId || t.id)}`;
  const copy = async (t: Title) => {
    try {
      await navigator.clipboard.writeText(shareLink(t));
      setCopied(t.id);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      setNotice({ kind: "error", text: "Could not copy the link." });
    }
  };
  const share = async (t: Title) => {
    if (navigator.share) {
      await navigator
        .share({ title: t.title, text: `Watch ${t.title} on BQ SQWAD TV`, url: shareLink(t) })
        .catch(() => undefined);
    } else void copy(t);
  };

  const startDeposit = async () => {
    if (!account) return;
    const major = Number(deposit);
    const minor = Math.round(major * 10 ** digitsFor(account.currency));
    if (!Number.isFinite(major) || minor <= 0)
      return setNotice({ kind: "error", text: "Enter an amount to deposit." });
    try {
      const body = await api("/api/public/v1/advertise/account/deposit", {
        method: "POST",
        body: JSON.stringify({ amountMinor: minor, returnPath: "/producer/promote" }),
      });
      window.location.href = String(body["authorizationUrl"]);
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    }
  };

  const submitFunded = async (campaign: Campaign) => {
    try {
      await api(`/api/public/v1/advertise/campaigns/${encodeURIComponent(campaign.id)}/submit`, {
        method: "POST",
        body: "{}",
      });
      setNotice({ kind: "ok", text: "Promotion sent to BQ SQWAD for approval." });
      await load();
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    }
  };

  const stop = async (campaign: Campaign) => {
    if (
      !window.confirm(
        "Stop this promotion? It disappears and the unused money returns to your ads account.",
      )
    )
      return;
    try {
      await api(`/api/public/v1/advertise/campaigns/${encodeURIComponent(campaign.id)}/stop`, {
        method: "POST",
        body: "{}",
      });
      setNotice({
        kind: "ok",
        text: "Promotion stopped. Unused money is back in your ads account.",
      });
      await load();
    } catch (error) {
      setNotice({ kind: "error", text: (error as Error).message });
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {notice && (
        <div
          role="status"
          className={`rounded-2xl border p-3 text-sm ${notice.kind === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-red-300 bg-red-50 text-red-700"}`}
        >
          {notice.text}
        </div>
      )}

      <section className="rounded-2xl border border-border bg-card p-5">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Wallet size={18} /> Ads account
        </h2>
        {account ? (
          <div className="mt-2 space-y-3">
            <p className="text-sm">
              Balance{" "}
              <strong className="text-xl">
                {formatMinorCurrency(account.balanceMinor, account.currency)}
              </strong>
              <span className="ml-2 text-xs text-muted-foreground">
                ({account.status.replace("_", " ").toLowerCase()})
              </span>
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-sm">
                Deposit ({account.currency})
                <input
                  className={`${input} mt-1 w-40`}
                  type="number"
                  min={0}
                  value={deposit}
                  onChange={(e) => setDeposit(e.target.value)}
                  placeholder={
                    prices?.minDepositMinor
                      ? String(prices.minDepositMinor / 10 ** digitsFor(account.currency))
                      : ""
                  }
                />
              </label>
              <button
                type="button"
                onClick={() => void startDeposit()}
                className="min-h-11 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground"
              >
                Deposit with Paystack
              </button>
              {prices?.minDepositMinor != null && (
                <span className="text-xs text-muted-foreground">
                  Smallest deposit {formatMinorCurrency(prices.minDepositMinor, account.currency)}
                </span>
              )}
            </div>
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            Your ads account opens automatically when you create your first promotion. Then deposit
            with Paystack to send it for approval.
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-border bg-card p-5">
        <h2 className="text-lg font-bold">Your approved titles</h2>
        <p className="text-sm text-muted-foreground">
          Share the link anywhere, or pay to promote a title across BQ SQWAD TV.
        </p>
        {titles.length === 0 && (
          <p className="mt-4 text-sm text-muted-foreground">
            No approved titles yet. Titles appear here once BQ SQWAD approves them.
          </p>
        )}
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {titles.map((t) => (
            <article key={t.id} className="flex gap-3 rounded-xl border border-border p-3">
              {t.posterUrl ? (
                <img src={t.posterUrl} alt="" className="h-24 w-16 rounded-lg object-cover" />
              ) : (
                <div className="h-24 w-16 rounded-lg bg-muted" />
              )}
              <div className="min-w-0 flex-1 space-y-2">
                <p className="truncate font-semibold">{t.title}</p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void copy(t)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs"
                  >
                    {copied === t.id ? <Check size={12} /> : <Copy size={12} />}{" "}
                    {copied === t.id ? "Copied" : "Copy link"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void share(t)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs"
                  >
                    <Share2 size={12} /> Share
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelected(t)}
                    className="inline-flex items-center gap-1 rounded-lg bg-primary px-2 py-1 text-xs font-bold text-primary-foreground"
                  >
                    <Megaphone size={12} /> Promote
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      {selected && prices && (
        <PromoteForm
          key={selected.id}
          title={selected}
          prices={prices}
          api={api}
          token={token}
          onClose={() => setSelected(null)}
          onDone={async (text, ok) => {
            setNotice({ kind: ok ? "ok" : "error", text });
            if (ok) setSelected(null);
            await load();
          }}
        />
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-bold">Your promotions</h2>
        {campaigns.length === 0 && (
          <p className="text-sm text-muted-foreground">No promotions yet.</p>
        )}
        {campaigns.map((c) => (
          <article key={c.id} className="rounded-2xl border border-border bg-card p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-bold">{c.title}</h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_STYLE[c.status] ?? ""}`}
              >
                {STATUS_LABEL[c.status] ?? c.status}
              </span>
              {c.status === "AWAITING_FUNDS" && (
                <button
                  type="button"
                  onClick={() => void submitFunded(c)}
                  className="ml-auto inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground"
                >
                  <Megaphone size={14} /> Send for approval
                </button>
              )}
              {(c.status === "ACTIVE" ||
                c.status === "PAUSED" ||
                c.status === "PENDING_REVIEW" ||
                c.status === "AWAITING_FUNDS") && (
                <button
                  type="button"
                  onClick={() => void stop(c)}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-300 px-3 py-1.5 text-xs font-semibold text-red-600"
                >
                  <StopCircle size={14} /> Stop
                </button>
              )}
            </div>
            {c.reviewNote && (
              <p className="mt-1 text-xs text-amber-700">BQ SQWAD: {c.reviewNote}</p>
            )}
            <div className="mt-3">
              <CampaignStats campaign={c} />
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}

function PromoteForm({
  title,
  prices,
  api,
  token,
  onClose,
  onDone,
}: {
  title: Title;
  prices: Prices;
  api: (url: string, init?: RequestInit) => Promise<Record<string, unknown>>;
  token: string;
  onClose: () => void;
  onDone: (text: string, ok: boolean) => Promise<void>;
}) {
  const [views, setViews] = useState(Math.max(1000, prices.minViews));
  const [days, setDays] = useState(Math.min(30, prices.maxDurationDays));
  const [countries, setCountries] = useState<string[]>([]);
  const [posterUrl, setPosterUrl] = useState(title.posterUrl ?? "");
  // How the title is promoted: a poster banner, or a video playing the title's free trailer.
  const [style, setStyle] = useState<"banner" | "video">(title.hasTrailer ? "video" : "banner");
  const [cta, setCta] = useState<AdCta>("Watch now");
  const [trailerReady, setTrailerReady] = useState(!!title.hasTrailer);
  const [trailerProgress, setTrailerProgress] = useState<number | null>(null);
  const [trailerError, setTrailerError] = useState<string | null>(null);
  const addTrailer = async (file: File) => {
    setTrailerError(null);
    setTrailerProgress(0);
    try {
      await uploadTitleTrailer(
        title.assetId || title.id,
        file,
        await getWebAuthHeaders(token),
        (fraction) => setTrailerProgress(Math.round(fraction * 100)),
      );
      setTrailerReady(true);
      setStyle("video");
    } catch (error) {
      setTrailerError((error as Error).message);
    } finally {
      setTrailerProgress(null);
    }
  };
  const [platforms, setPlatforms] = useState<Array<"web" | "android">>(["web", "android"]);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [accept, setAccept] = useState(false);
  const enabled = useMemo(
    () =>
      Object.entries(prices.countries)
        .filter(([, row]) => row.enabled)
        .map(([code]) => code)
        .sort((a, b) => countryName(a).localeCompare(countryName(b))),
    [prices],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void api("/api/public/v1/advertise/quote", {
        method: "POST",
        body: JSON.stringify({ format: "promo", targetCountries: countries, viewsTarget: views }),
      })
        .then((body) => setQuote(body as unknown as Quote))
        .catch(() => setQuote(null));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [api, countries, views]);

  const submit = async () => {
    setBusy(true);
    try {
      const body = await api("/api/public/v1/advertise/campaigns", {
        method: "POST",
        body: JSON.stringify({
          title: title.title.slice(0, 80),
          advertiserName: "BQ SQWAD TV",
          format: "promo",
          promoStyle: style,
          ctaLabel: cta,
          category: "entertainment",
          creativeUrl: posterUrl.trim() || null,
          assetId: title.assetId || title.id,
          targetCountries: countries,
          viewsTarget: views,
          durationDays: days,
          platforms,
          arconCertificateUrl: null,
          arconCertificateNumber: null,
          acceptTerms: true,
        }),
      });
      await onDone(
        body["submitted"]
          ? "Promotion sent to BQ SQWAD for approval. The money is held in your ads account until it runs."
          : "Promotion saved. Deposit into your ads account, then tap “Send for approval”.",
        true,
      );
    } catch (error) {
      await onDone((error as Error).message, false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-2xl border-2 border-primary bg-card p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold">Promote “{title.title}”</h2>
        <button type="button" onClick={onClose} className="text-sm text-muted-foreground underline">
          Cancel
        </button>
      </div>
      <div>
        <p className="text-sm font-semibold">How should your title be promoted?</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setStyle("banner")}
            className={`rounded-xl border-2 p-3 text-left ${style === "banner" ? "border-primary bg-primary/10" : "border-border"}`}
          >
            <span className="flex items-center gap-2 font-bold">
              <ImageIcon className="h-4 w-4" /> Banner
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              Your poster slides with the other banners. Viewers tap it to open your title and watch
              the trailer.
            </span>
          </button>
          <button
            type="button"
            onClick={() => trailerReady && setStyle("video")}
            disabled={!trailerReady}
            className={`rounded-xl border-2 p-3 text-left disabled:opacity-70 ${style === "video" ? "border-primary bg-primary/10" : "border-border"}`}
          >
            <span className="flex items-center gap-2 font-bold">
              <Film className="h-4 w-4" /> Video (your trailer)
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              {trailerReady
                ? "Your trailer plays by itself in a movie card among the titles, and moves on to the next video when it ends."
                : "Upload a trailer for this title first to promote it as a video."}
            </span>
          </button>
        </div>
        {!trailerReady && (
          <div className="mt-3 rounded-xl border border-dashed border-border p-3 text-sm">
            <label
              className={`inline-flex cursor-pointer items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-foreground ${trailerProgress !== null ? "pointer-events-none opacity-60" : ""}`}
            >
              <Film className="h-4 w-4" />
              {trailerProgress !== null
                ? `Uploading ${trailerProgress}%`
                : "Upload a trailer (about 5 minutes)"}
              <input
                type="file"
                accept={TRAILER_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void addTrailer(file);
                }}
              />
            </label>
            {trailerError && <p className="mt-2 text-xs text-red-600">{trailerError}</p>}
          </div>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="text-sm font-semibold">
          Views you want (all countries together)
          <input
            className={`${input} mt-1`}
            type="number"
            min={prices.minViews}
            step={1000}
            value={views}
            onChange={(e) =>
              setViews(
                Math.max(prices.minViews, Math.round(Number(e.target.value)) || prices.minViews),
              )
            }
          />
        </label>
        <label className="text-sm font-semibold">
          Run for (days)
          <input
            className={`${input} mt-1`}
            type="number"
            min={1}
            max={prices.maxDurationDays}
            value={days}
            onChange={(e) =>
              setDays(
                Math.min(
                  prices.maxDurationDays,
                  Math.max(1, Math.round(Number(e.target.value)) || 1),
                ),
              )
            }
          />
        </label>
        <label className="text-sm font-semibold">
          {style === "video"
            ? "Cover picture before the trailer plays (https)"
            : "Poster image link (https)"}
          <input
            className={`${input} mt-1`}
            value={posterUrl}
            onChange={(e) => setPosterUrl(e.target.value)}
          />
        </label>
        <AdFileUpload kind="image" label="Upload a poster" onUploaded={setPosterUrl} />
        <label className="text-sm font-semibold">
          Button on your promotion
          <select
            className={`${input} mt-1`}
            value={cta}
            onChange={(e) => setCta(e.target.value as AdCta)}
          >
            {AD_CTA_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs font-normal text-muted-foreground">
            What viewers see on the button, for example “Watch now” or “View now”.
          </span>
        </label>
      </div>
      <div>
        <p className="text-sm font-semibold">
          Countries (none selected = every country that allows ads, Nigeria included — promoting
          your own title needs no ARCON certificate)
        </p>
        <div className="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
          {enabled.map((code) => (
            <button
              key={code}
              type="button"
              onClick={() =>
                setCountries(
                  countries.includes(code)
                    ? countries.filter((c) => c !== code)
                    : [...countries, code],
                )
              }
              className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${countries.includes(code) ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
            >
              {countryName(code)}
            </button>
          ))}
        </div>
      </div>
      <div className="flex gap-4 text-sm">
        {(["web", "android"] as const).map((p) => (
          <label key={p} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={platforms.includes(p)}
              onChange={(e) =>
                setPlatforms(
                  e.target.checked ? [...platforms, p] : platforms.filter((x) => x !== p),
                )
              }
            />
            {p === "web" ? "Website" : "Android app"}
          </label>
        ))}
      </div>
      {quote && (
        <p className="rounded-xl bg-muted p-3 text-sm">
          Up to <strong>{formatMinorCurrency(quote.holdMinor, quote.currency)}</strong> for{" "}
          {views.toLocaleString()} views. Each view is charged at the viewer's country price; unused
          money comes back.
          {!quote.enoughBalance &&
            ` Your balance is short by ${formatMinorCurrency(quote.shortMinor, quote.currency)}.`}
        </p>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={accept}
          onChange={(e) => setAccept(e.target.checked)}
          className="mt-1"
        />
        I own the rights to this title and accept the BQ SQWAD Ads terms. BQ SQWAD checks every
        promotion before it shows.
      </label>
      <button
        type="button"
        disabled={busy || !accept || platforms.length === 0}
        onClick={() => void submit()}
        className="min-h-11 rounded-xl bg-primary px-6 text-sm font-bold text-primary-foreground disabled:opacity-50"
      >
        {busy ? "Saving…" : "Create promotion"}
      </button>
    </section>
  );
}
