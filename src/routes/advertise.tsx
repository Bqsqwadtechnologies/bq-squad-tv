import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  BarChart3,
  Globe2,
  Megaphone,
  ShieldCheck,
  StopCircle,
  Wallet,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import {
  CampaignStats,
  countryName,
  STATUS_LABEL,
  STATUS_STYLE,
  type Campaign,
} from "@/components/ads/campaign-ui";
import { formatMinorCurrency } from "@/lib/format-money";
import {
  getActiveWebIdToken,
  getWebAuthHeaders,
  restoreWebSession,
} from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/advertise")({
  component: AdvertisePage,
  head: () => ({
    meta: [
      { title: "Advertise with us | BQ SQWAD Ads" },
      {
        name: "description",
        content:
          "Place banner and video ads across BQ SQWAD TV on the web and Android. Pick your countries, pay per view from your wallet and stop any time.",
      },
    ],
  }),
});

type Price = { currency: string; bannerCpmMinor: number; videoCpmMinor: number };
type PricesResponse = {
  prices: {
    defaultPrice: Price;
    countries: Record<string, Price>;
    minViews: number;
    repeatViewCooldownSeconds: number;
    maxChargedViewsPerViewerPerDay: number;
  };
  categories: string[];
  wallet: { balanceMinor: number; currency: string };
  yourCountry: string | null;
};
type Quote = {
  currency: string;
  balanceMinor: number;
  perCountryMicro: Record<string, number>;
  defaultMicro: number;
  holdMinor: number;
  enoughBalance: boolean;
};
const cpmLabel = (micro: number, currency: string) =>
  formatMinorCurrency(Math.round(micro / 1000), currency);

async function authedFetch(url: string, init: RequestInit = {}) {
  let token = await getActiveWebIdToken();
  if (!token) token = await restoreWebSession();
  if (!token) throw new Error("SIGN_IN");
  return fetch(url, {
    ...init,
    cache: "no-store",
    headers: {
      ...(await getWebAuthHeaders(token)),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

async function readError(response: Response) {
  try {
    const body = (await response.json()) as { error?: { message?: string }; message?: string };
    return body.error?.message ?? body.message ?? "Something went wrong.";
  } catch {
    return "Something went wrong.";
  }
}

const emptyForm = {
  title: "",
  advertiserName: "",
  format: "banner" as "banner" | "video",
  category: "business",
  creativeUrl: "",
  videoUrl: "",
  clickUrl: "",
  privacyPolicyUrl: "",
  termsUrl: "",
  arconCertificateUrl: "",
  worldwide: false,
  countries: [] as string[],
  viewsTarget: 10_000,
  web: true,
  android: true,
  acceptTerms: false,
};

function AdvertisePage() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [tab, setTab] = useState<"create" | "campaigns">("campaigns");
  const [info, setInfo] = useState<PricesResponse | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [wallet, setWallet] = useState<{ balanceMinor: number; currency: string } | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [pricesRes, campaignsRes] = await Promise.all([
        authedFetch("/api/public/v1/advertise/prices"),
        authedFetch("/api/public/v1/advertise/campaigns"),
      ]);
      if (pricesRes.ok) setInfo((await pricesRes.json()) as PricesResponse);
      if (campaignsRes.ok) {
        const body = (await campaignsRes.json()) as {
          campaigns: Campaign[];
          wallet: { balanceMinor: number; currency: string };
        };
        setCampaigns(body.campaigns);
        setWallet(body.wallet);
        setTab((current) => (body.campaigns.length === 0 ? "create" : current));
      }
      setSignedIn(true);
    } catch (error) {
      if (error instanceof Error && error.message === "SIGN_IN") setSignedIn(false);
      else setNotice({ kind: "error", text: "Could not load your ads. Refresh to try again." });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="legacy-light-surface min-h-screen bg-[#f7f9fe] text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <a href="/" aria-label="BQ SQWAD TV home" className="flex items-center gap-2">
            <BrandLogo />
          </a>
          <nav className="flex items-center gap-4 text-sm font-semibold text-slate-600">
            <a href="/wallet" className="hover:text-blue-700">
              Wallet
            </a>
            <a href="/" className="hover:text-blue-700">
              Home
            </a>
          </nav>
        </div>
      </header>

      <section className="bg-gradient-to-r from-blue-700 via-indigo-700 to-slate-900 text-white">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
          <p className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-bold uppercase tracking-wider">
            <Megaphone size={14} /> BQ SQWAD Ads
          </p>
          <h1 className="mt-4 text-3xl font-black sm:text-5xl">Advertise with us</h1>
          <p className="mt-3 max-w-2xl text-base text-white/85 sm:text-lg">
            Show your product to viewers across BQ SQWAD TV on the web and the Android app. Choose
            your countries, pay only for the views you get, and stop whenever you like.
          </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-4">
            {[
              { icon: Globe2, text: "Country targeting — we detect each viewer's country" },
              { icon: Wallet, text: "Pay per view from your wallet, at each country's price" },
              { icon: ShieldCheck, text: "Every ad is checked and approved by our team" },
              { icon: BarChart3, text: "Live views, impressions and taps in your dashboard" },
            ].map(({ icon: Icon, text }) => (
              <div key={text} className="flex items-start gap-2 rounded-2xl bg-white/10 p-3 text-sm">
                <Icon size={18} className="mt-0.5 shrink-0" />
                <span>{text}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {notice && (
          <div
            role="status"
            className={`mb-6 rounded-2xl border p-4 text-sm font-medium ${notice.kind === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-700"}`}
          >
            {notice.text}
          </div>
        )}

        {signedIn === false && (
          <div className="rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <h2 className="text-xl font-bold">Sign in to place an ad</h2>
            <p className="mt-2 text-sm text-slate-600">
              Use your BQ SQWAD TV account. Your ad budget is paid from your wallet.
            </p>
            <a
              href="/account"
              className="mt-5 inline-flex min-h-11 items-center rounded-xl bg-blue-700 px-6 font-bold text-white hover:bg-blue-800"
            >
              Sign in
            </a>
          </div>
        )}

        {signedIn === null && <p className="text-sm text-slate-500">Loading…</p>}

        {signedIn && (
          <>
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
                {(
                  [
                    ["campaigns", `My ads (${campaigns.length})`],
                    ["create", "Create an ad"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTab(key)}
                    className={`min-h-10 rounded-lg px-4 text-sm font-bold ${tab === key ? "bg-blue-700 text-white" : "text-slate-600 hover:text-blue-700"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {wallet && (
                <a
                  href="/wallet"
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold"
                >
                  <Wallet size={16} className="text-blue-700" />
                  Wallet: {formatMinorCurrency(wallet.balanceMinor, wallet.currency)}
                  <span className="text-blue-700">Top up</span>
                </a>
              )}
            </div>

            {tab === "create" && info && (
              <CreateCampaign
                info={info}
                onCreated={async () => {
                  setNotice({
                    kind: "ok",
                    text: "Your ad was sent for approval. Your budget is held in your wallet and you are charged only for views.",
                  });
                  await load();
                  setTab("campaigns");
                }}
                onError={(text) => setNotice({ kind: "error", text })}
              />
            )}
            {tab === "campaigns" && (
              <CampaignList
                campaigns={campaigns}
                onChanged={async (text) => {
                  setNotice({ kind: "ok", text });
                  await load();
                }}
                onError={(text) => setNotice({ kind: "error", text })}
              />
            )}

            {info && <PriceTable info={info} />}
          </>
        )}
      </main>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-sm font-semibold text-slate-800">{label}</span>
      {hint && <span className="mt-0.5 block text-xs text-slate-500">{hint}</span>}
      <div className="mt-1.5">{children}</div>
    </label>
  );
}

const inputClass =
  "w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20";

function CreateCampaign({
  info,
  onCreated,
  onError,
}: {
  info: PricesResponse;
  onCreated: () => Promise<void>;
  onError: (text: string) => void;
}) {
  const [form, setForm] = useState(() => ({
    ...emptyForm,
    viewsTarget: Math.max(info.prices.minViews, 10_000),
    countries: info.yourCountry ? [info.yourCountry] : [],
  }));
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [addCode, setAddCode] = useState("");
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const countries = form.worldwide ? [] : form.countries;
  const needsArcon = !form.worldwide && form.countries.includes("NG");
  const knownCountries = useMemo(
    () =>
      Object.keys(info.prices.countries).sort((a, b) =>
        countryName(a).localeCompare(countryName(b)),
      ),
    [info.prices.countries],
  );

  useEffect(() => {
    if (!form.worldwide && form.countries.length === 0) {
      setQuote(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const response = await authedFetch("/api/public/v1/advertise/quote", {
          method: "POST",
          body: JSON.stringify({
            format: form.format,
            targetCountries: countries,
            viewsTarget: form.viewsTarget,
          }),
        });
        if (!response.ok) {
          setQuoteError(await readError(response));
          setQuote(null);
          return;
        }
        setQuoteError(null);
        setQuote((await response.json()) as Quote);
      } catch {
        setQuoteError("Could not work out the price right now.");
      }
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.format, form.worldwide, form.countries.join(","), form.viewsTarget]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const platforms = [form.web ? "web" : null, form.android ? "android" : null].filter(Boolean);
      const response = await authedFetch("/api/public/v1/advertise/campaigns", {
        method: "POST",
        body: JSON.stringify({
          title: form.title,
          advertiserName: form.advertiserName,
          format: form.format,
          category: form.category,
          creativeUrl: form.creativeUrl,
          videoUrl: form.format === "video" ? form.videoUrl : null,
          clickUrl: form.clickUrl,
          privacyPolicyUrl: form.privacyPolicyUrl,
          termsUrl: form.termsUrl,
          arconCertificateUrl: form.arconCertificateUrl || null,
          targetCountries: countries,
          viewsTarget: form.viewsTarget,
          platforms,
          acceptTerms: form.acceptTerms,
        }),
      });
      if (!response.ok) {
        onError(await readError(response));
        return;
      }
      setForm({ ...emptyForm });
      await onCreated();
    } catch {
      onError("Could not send your ad. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const toggleCountry = (code: string) =>
    set(
      "countries",
      form.countries.includes(code)
        ? form.countries.filter((c) => c !== code)
        : [...form.countries, code],
    );

  return (
    <form
      onSubmit={submit}
      className="grid gap-6 lg:grid-cols-[1fr_340px]"
      aria-label="Create an ad"
    >
      <div className="space-y-6 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <div>
          <h2 className="text-lg font-bold">1. Your ad</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Ad name">
              <input
                className={inputClass}
                required
                minLength={2}
                maxLength={80}
                value={form.title}
                onChange={(e) => set("title", e.target.value)}
                placeholder="Christmas sale"
              />
            </Field>
            <Field label="Business or brand name">
              <input
                className={inputClass}
                required
                minLength={2}
                maxLength={80}
                value={form.advertiserName}
                onChange={(e) => set("advertiserName", e.target.value)}
              />
            </Field>
            <Field label="Ad type">
              <div className="grid grid-cols-2 gap-2">
                {(["banner", "video"] as const).map((format) => (
                  <button
                    key={format}
                    type="button"
                    onClick={() => set("format", format)}
                    className={`min-h-11 rounded-xl border text-sm font-bold ${form.format === format ? "border-blue-700 bg-blue-50 text-blue-800" : "border-slate-300 text-slate-600"}`}
                  >
                    {format === "banner" ? "Banner (image)" : "Video (ad break)"}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Category">
              <select
                className={inputClass}
                value={form.category}
                onChange={(e) => set("category", e.target.value)}
              >
                {info.categories.map((category) => (
                  <option key={category} value={category}>
                    {category.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </div>

        <div>
          <h2 className="text-lg font-bold">2. Links</h2>
          <p className="mt-1 text-xs text-slate-500">
            Paste https:// links. Banners look best at 1200 × 300 (wide).
          </p>
          <div className="mt-4 grid gap-4">
            <Field
              label={form.format === "video" ? "Poster image link" : "Banner image link"}
              hint="A .jpg, .png or .webp image"
            >
              <input
                className={inputClass}
                type="url"
                required
                value={form.creativeUrl}
                onChange={(e) => set("creativeUrl", e.target.value)}
                placeholder="https://"
              />
            </Field>
            {form.format === "video" && (
              <Field label="Video link" hint="An .mp4 file, 5 to 60 seconds">
                <input
                  className={inputClass}
                  type="url"
                  required
                  value={form.videoUrl}
                  onChange={(e) => set("videoUrl", e.target.value)}
                  placeholder="https://"
                />
              </Field>
            )}
            <Field label="Where people go when they tap your ad" hint="Your website or any link">
              <input
                className={inputClass}
                type="url"
                required
                value={form.clickUrl}
                onChange={(e) => set("clickUrl", e.target.value)}
                placeholder="https://"
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Your privacy policy link">
                <input
                  className={inputClass}
                  type="url"
                  required
                  value={form.privacyPolicyUrl}
                  onChange={(e) => set("privacyPolicyUrl", e.target.value)}
                  placeholder="https://"
                />
              </Field>
              <Field label="Your terms link">
                <input
                  className={inputClass}
                  type="url"
                  required
                  value={form.termsUrl}
                  onChange={(e) => set("termsUrl", e.target.value)}
                  placeholder="https://"
                />
              </Field>
            </div>
          </div>
        </div>

        <div>
          <h2 className="text-lg font-bold">3. Countries</h2>
          <label className="mt-3 flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={form.worldwide}
              onChange={(e) => set("worldwide", e.target.checked)}
              className="h-4 w-4"
            />
            Show in every country
          </label>
          {!form.worldwide && (
            <>
              <div className="mt-3 flex flex-wrap gap-2">
                {[...new Set([...knownCountries, ...form.countries])].map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => toggleCountry(code)}
                    aria-pressed={form.countries.includes(code)}
                    className={`min-h-9 rounded-full border px-3 text-xs font-bold ${form.countries.includes(code) ? "border-blue-700 bg-blue-700 text-white" : "border-slate-300 bg-white text-slate-700"}`}
                  >
                    {countryName(code)}
                  </button>
                ))}
              </div>
              <div className="mt-3 flex gap-2">
                <input
                  className={`${inputClass} max-w-[160px] uppercase`}
                  maxLength={2}
                  placeholder="Country code"
                  value={addCode}
                  onChange={(e) => setAddCode(e.target.value.toUpperCase())}
                  aria-label="Add another country by its 2-letter code"
                />
                <button
                  type="button"
                  className="min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-bold"
                  onClick={() => {
                    if (/^[A-Z]{2}$/.test(addCode) && !form.countries.includes(addCode)) {
                      set("countries", [...form.countries, addCode]);
                    }
                    setAddCode("");
                  }}
                >
                  Add
                </button>
              </div>
            </>
          )}
          {(needsArcon || form.worldwide) && (
            <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
              <Field
                label={needsArcon ? "ARCON approval certificate link (required for Nigeria)" : "ARCON approval certificate link (optional)"}
                hint={
                  needsArcon
                    ? "Ads shown in Nigeria must carry an ARCON Certificate of Approval."
                    : "Without it, a worldwide ad is shown everywhere except Nigeria."
                }
              >
                <input
                  className={inputClass}
                  type="url"
                  required={needsArcon}
                  value={form.arconCertificateUrl}
                  onChange={(e) => set("arconCertificateUrl", e.target.value)}
                  placeholder="https://"
                />
              </Field>
            </div>
          )}
        </div>

        <div>
          <h2 className="text-lg font-bold">4. Views and where it shows</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field
              label="Number of views"
              hint={`At least ${info.prices.minViews.toLocaleString()}`}
            >
              <input
                className={inputClass}
                type="number"
                min={info.prices.minViews}
                step={100}
                required
                value={form.viewsTarget}
                onChange={(e) => set("viewsTarget", Number(e.target.value) || 0)}
              />
            </Field>
            <Field label="Show on">
              <div className="flex gap-4 pt-2 text-sm font-medium">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.web}
                    onChange={(e) => set("web", e.target.checked)}
                  />
                  Website
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form.android}
                    onChange={(e) => set("android", e.target.checked)}
                  />
                  Android app
                </label>
              </div>
            </Field>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {form.format === "banner"
              ? "Banners rotate on the home page and on the movies, series and live TV pages."
              : "Video ads play in ad breaks in the player."}{" "}
            A view is counted when your ad is on screen. The same viewer is counted again only
            after {Math.round(info.prices.repeatViewCooldownSeconds / 60)} minutes, and at most{" "}
            {info.prices.maxChargedViewsPerViewerPerDay} times a day.
          </p>
        </div>

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            required
            checked={form.acceptTerms}
            onChange={(e) => set("acceptTerms", e.target.checked)}
            className="mt-0.5 h-4 w-4"
          />
          <span>
            I confirm this ad is mine to place, is truthful, and follows the{" "}
            <a href="/legal/terms" className="font-semibold text-blue-700 underline">
              BQ SQWAD terms
            </a>
            . No gambling, alcohol, tobacco, adult or weapons ads.
          </span>
        </label>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
          <div className="aspect-[4/1] bg-slate-100">
            {form.creativeUrl.startsWith("https://") ? (
              <img
                src={form.creativeUrl}
                alt="Your ad preview"
                className="h-full w-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-slate-400">
                Ad preview
              </div>
            )}
          </div>
          <p className="px-4 py-2 text-xs text-slate-500">
            Sponsored · {form.advertiserName || "Your brand"}
          </p>
        </div>
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="font-bold">Cost</h3>
          {quoteError && <p className="mt-2 text-sm text-red-600">{quoteError}</p>}
          {!quote && !quoteError && (
            <p className="mt-2 text-sm text-slate-500">Pick at least one country.</p>
          )}
          {quote && (
            <div className="mt-3 space-y-3 text-sm">
              <ul className="max-h-48 space-y-1 overflow-auto">
                {Object.entries(quote.perCountryMicro).map(([code, micro]) => (
                  <li key={code} className="flex justify-between gap-2">
                    <span>{countryName(code)}</span>
                    <span className="font-semibold">
                      {cpmLabel(micro, quote.currency)} / 1,000 views
                    </span>
                  </li>
                ))}
                {quote.defaultMicro > 0 && (
                  <li className="flex justify-between gap-2">
                    <span>Other countries</span>
                    <span className="font-semibold">
                      {cpmLabel(quote.defaultMicro, quote.currency)} / 1,000 views
                    </span>
                  </li>
                )}
              </ul>
              <div className="rounded-xl bg-slate-50 p-3">
                <div className="flex justify-between">
                  <span>Budget held now</span>
                  <span className="font-bold">
                    {formatMinorCurrency(quote.holdMinor, quote.currency)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  This covers {form.viewsTarget.toLocaleString()} views at the highest country
                  price. You pay only for real views, at each viewer's country price. Anything not
                  used comes back to your wallet when the ad finishes, is stopped or is not
                  approved.
                </p>
              </div>
              <div className="flex justify-between text-xs">
                <span>Wallet balance</span>
                <span className={quote.enoughBalance ? "text-emerald-700" : "text-red-600"}>
                  {formatMinorCurrency(quote.balanceMinor, quote.currency)}
                </span>
              </div>
              {!quote.enoughBalance && (
                <a
                  href="/wallet"
                  className="block rounded-xl bg-amber-100 p-3 text-center text-xs font-bold text-amber-900"
                >
                  Top up your wallet to place this ad
                </a>
              )}
            </div>
          )}
          <button
            type="submit"
            disabled={saving || !quote?.enoughBalance || !form.acceptTerms || (!form.web && !form.android)}
            className="mt-4 min-h-12 w-full rounded-xl bg-blue-700 font-bold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Sending…" : "Pay and send for approval"}
          </button>
        </div>
      </aside>
    </form>
  );
}

function CampaignList({
  campaigns,
  onChanged,
  onError,
}: {
  campaigns: Campaign[];
  onChanged: (text: string) => Promise<void>;
  onError: (text: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  if (campaigns.length === 0) {
    return (
      <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
        You have no ads yet. Create your first ad to get started.
      </div>
    );
  }
  const stop = async (campaign: Campaign) => {
    if (
      !window.confirm(
        `Stop “${campaign.title}”? It disappears straight away, you will not be charged again, and the unused budget goes back to your wallet.`,
      )
    )
      return;
    setBusy(campaign.id);
    try {
      const response = await authedFetch(
        `/api/public/v1/advertise/campaigns/${encodeURIComponent(campaign.id)}/stop`,
        { method: "POST" },
      );
      if (!response.ok) {
        onError(await readError(response));
        return;
      }
      const body = (await response.json()) as { refundedMinor: number };
      await onChanged(
        `Ad stopped. ${formatMinorCurrency(body.refundedMinor, campaign.currency)} went back to your wallet.`,
      );
    } catch {
      onError("Could not stop the ad. Try again.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-4">
      {campaigns.map((campaign) => (
        <article
          key={campaign.id}
          className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
        >
          <div className="flex flex-col gap-4 sm:flex-row">
            <img
              src={campaign.creativeUrl}
              alt=""
              className="h-20 w-full rounded-xl object-cover sm:w-64"
              referrerPolicy="no-referrer"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lg font-bold">{campaign.title}</h3>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_STYLE[campaign.status] ?? "bg-slate-100"}`}
                >
                  {STATUS_LABEL[campaign.status] ?? campaign.status}
                </span>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold capitalize">
                  {campaign.format}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                {campaign.territoryCodes.length
                  ? campaign.territoryCodes.map(countryName).join(", ")
                  : campaign.excludedTerritoryCodes.length
                    ? `Every country except ${campaign.excludedTerritoryCodes.map(countryName).join(", ")}`
                    : "Every country"}{" "}
                · {campaign.platforms.map((p) => (p === "web" ? "Website" : "Android app")).join(" & ")}
              </p>
              {campaign.reviewNote && (
                <p className="mt-2 rounded-xl bg-slate-50 p-2 text-xs text-slate-700">
                  Note from BQ SQWAD: {campaign.reviewNote}
                </p>
              )}
            </div>
            {["PENDING_REVIEW", "ACTIVE", "PAUSED"].includes(campaign.status) && (
              <button
                type="button"
                disabled={busy === campaign.id}
                onClick={() => void stop(campaign)}
                className="inline-flex min-h-11 items-center justify-center gap-2 self-start rounded-xl border border-red-200 px-4 text-sm font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                <StopCircle size={16} /> {busy === campaign.id ? "Stopping…" : "Stop ad"}
              </button>
            )}
          </div>
          <div className="mt-5">
            <CampaignStats campaign={campaign} />
          </div>
        </article>
      ))}
    </div>
  );
}

function PriceTable({ info }: { info: PricesResponse }) {
  const rows = Object.entries(info.prices.countries).sort((a, b) =>
    countryName(a[0]).localeCompare(countryName(b[0])),
  );
  return (
    <section className="mt-10 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
      <h2 className="text-lg font-bold">Prices per 1,000 views</h2>
      <p className="mt-1 text-xs text-slate-500">
        Each view is charged at the price of the viewer's country, converted to your wallet
        currency on the day you place the ad.
      </p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[420px] text-left text-sm">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="py-2 font-semibold">Country</th>
              <th className="py-2 font-semibold">Banner</th>
              <th className="py-2 font-semibold">Video</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([code, price]) => (
              <tr key={code} className="border-t border-slate-100">
                <td className="py-2">{countryName(code)}</td>
                <td className="py-2">{formatMinorCurrency(price.bannerCpmMinor, price.currency)}</td>
                <td className="py-2">{formatMinorCurrency(price.videoCpmMinor, price.currency)}</td>
              </tr>
            ))}
            <tr className="border-t border-slate-100 text-slate-600">
              <td className="py-2">All other countries</td>
              <td className="py-2">
                {formatMinorCurrency(info.prices.defaultPrice.bannerCpmMinor, info.prices.defaultPrice.currency)}
              </td>
              <td className="py-2">
                {formatMinorCurrency(info.prices.defaultPrice.videoCpmMinor, info.prices.defaultPrice.currency)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
