import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  BadgeCheck,
  BarChart3,
  Building2,
  Clock,
  Globe2,
  Megaphone,
  PlusCircle,
  Send,
  ShieldCheck,
  StopCircle,
  Wallet,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { AdFileUpload } from "@/components/ads/AdFileUpload";
import {
  CampaignStats,
  countryName,
  STATUS_LABEL,
  STATUS_STYLE,
  type Campaign,
} from "@/components/ads/campaign-ui";
import { formatMinorCurrency } from "@/lib/format-money";
import { getActiveWebIdToken, getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/advertise")({
  component: AdvertisePage,
  head: () => ({
    meta: [
      { title: "Advertise with us | BQ SQWAD Ads" },
      {
        name: "description",
        content:
          "Place banner, video and pop-up ads across BQ SQWAD TV on the web and Android. Prices in your own currency, pay per 1,000 views from your ads account, stop any time.",
      },
    ],
  }),
});

type CountryRow = {
  enabled: boolean;
  bannerPer1000Minor: number | null;
  videoPer1000Minor: number | null;
};
type PricesResponse = {
  currency: string;
  converted: boolean;
  yourCountry: string | null;
  countries: Record<string, CountryRow>;
  otherCountries: CountryRow;
  minViews: number;
  maxDurationDays: number;
  minDepositMinor: number | null;
  categories: string[];
};
type Business = {
  accountType: "individual" | "business";
  businessName: string;
  contactName: string;
  contactEmail: string;
  phone: string;
  address: string;
  city: string;
  country: string;
  websiteUrl: string;
  privacyPolicyUrl: string;
  termsUrl: string;
  socialUrl: string | null;
  registrationNumber: string | null;
  taxId: string | null;
  idDocumentUrl: string | null;
  businessDocumentUrl: string | null;
  arconRegistrationNumber: string | null;
};
type Account = {
  status: "PENDING_VERIFICATION" | "VERIFIED" | "REJECTED" | "SUSPENDED";
  kind: string;
  currency: string;
  balanceMinor: number;
  totalDepositedMinor: number;
  business: Business | null;
  verificationCode: string | null;
  reviewNote: string | null;
};
type LedgerRow = {
  id: string;
  kind: string;
  description: string;
  amountMinor: number;
  currency: string;
  createdAt: string | null;
};
type Quote = {
  currency: string;
  balanceMinor: number;
  holdMinor: number;
  enoughBalance: boolean;
  shortMinor: number;
};

const ACCOUNT_STATUS: Record<Account["status"], { label: string; style: string }> = {
  PENDING_VERIFICATION: {
    label: "Being verified by BQ SQWAD",
    style: "bg-amber-100 text-amber-800",
  },
  VERIFIED: { label: "Verified", style: "bg-emerald-100 text-emerald-800" },
  REJECTED: { label: "Not verified — update your details", style: "bg-red-100 text-red-700" },
  SUSPENDED: { label: "Suspended", style: "bg-red-100 text-red-700" },
};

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

const inputClass =
  "w-full min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20";

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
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

function Card({
  title,
  icon: Icon,
  children,
  action,
}: {
  title: string;
  icon: typeof Wallet;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-black">
          <Icon size={18} className="text-blue-700" /> {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function AdvertisePage() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [tab, setTab] = useState<"campaigns" | "create" | "account">("campaigns");
  const [info, setInfo] = useState<PricesResponse | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [account, setAccount] = useState<Account | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [minDeposit, setMinDeposit] = useState<number | null>(null);
  const [currency, setCurrency] = useState("USD");
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async (quiet = false) => {
    try {
      const [pricesRes, campaignsRes, accountRes] = await Promise.all([
        quiet ? Promise.resolve(null) : authedFetch("/api/public/v1/advertise/prices"),
        authedFetch("/api/public/v1/advertise/campaigns"),
        authedFetch("/api/public/v1/advertise/account"),
      ]);
      if (pricesRes?.ok) setInfo((await pricesRes.json()) as PricesResponse);
      if (campaignsRes.ok) {
        const body = (await campaignsRes.json()) as { campaigns: Campaign[] };
        setCampaigns(body.campaigns);
        if (!quiet)
          setTab((current) =>
            body.campaigns.length === 0 && current === "campaigns" ? "create" : current,
          );
      }
      if (accountRes.ok) {
        const body = (await accountRes.json()) as {
          account: Account | null;
          ledger: LedgerRow[];
          minDepositMinor: number | null;
          currency: string;
        };
        setAccount(body.account);
        setLedger(body.ledger);
        setMinDeposit(body.minDepositMinor);
        setCurrency(body.currency);
      }
      setSignedIn(true);
    } catch (error) {
      if (error instanceof Error && error.message === "SIGN_IN") setSignedIn(false);
      else if (!quiet)
        setNotice({ kind: "error", text: "Could not load your ads. Refresh to try again." });
    }
  }, []);

  // Coming back from Paystack: confirm the deposit, then show the new balance.
  useEffect(() => {
    const reference = new URLSearchParams(window.location.search).get("deposit");
    void (async () => {
      if (reference && /^[A-Za-z0-9_-]{8,100}$/.test(reference)) {
        try {
          const response = await authedFetch("/api/public/v1/payments/paystack/verify", {
            method: "POST",
            body: JSON.stringify({ reference }),
          });
          setNotice(
            response.ok
              ? { kind: "ok", text: "Deposit received. It is now in your ads account." }
              : { kind: "error", text: await readError(response) },
          );
        } catch {
          setNotice({
            kind: "error",
            text: "We could not confirm your deposit yet. Refresh in a minute.",
          });
        }
        window.history.replaceState(null, "", "/advertise");
        setTab("account");
      }
      await load();
    })();
  }, [load]);

  // Views and spend update live while the page is open.
  useEffect(() => {
    if (!signedIn) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 15_000);
    return () => clearInterval(timer);
  }, [signedIn, load]);

  const balance = account?.balanceMinor ?? 0;
  const totals = useMemo(() => {
    let views = 0;
    let impressions = 0;
    let clicks = 0;
    for (const c of campaigns) {
      views += c.chargedViews;
      impressions += c.impressions;
      clicks += c.clicks;
    }
    return {
      views,
      impressions,
      clicks,
      live: campaigns.filter((c) => c.status === "ACTIVE").length,
    };
  }, [campaigns]);

  return (
    <div className="legacy-light-surface min-h-screen bg-[#f7f9fe] text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <a href="/" aria-label="BQ SQWAD TV home" className="flex items-center gap-2">
            <BrandLogo />
          </a>
          <nav className="flex items-center gap-4 text-sm font-semibold text-slate-600">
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
            Banners, video ads and pop-ups across BQ SQWAD TV on the web and the Android app — seen
            by everyone, signed in or not. Prices are shown in your own currency. Fund your ads
            account, pick your countries and pay only for the views you get.
          </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-4">
            {[
              {
                icon: Globe2,
                text: "We detect each viewer's country and charge that country's price",
              },
              { icon: Wallet, text: "Your own ads account, funded with Paystack" },
              { icon: ShieldCheck, text: "Every advertiser and every ad is checked by our team" },
              { icon: BarChart3, text: "Live views, impressions and taps per country" },
            ].map(({ icon: Icon, text }) => (
              <div
                key={text}
                className="flex items-start gap-2 rounded-2xl bg-white/10 p-3 text-sm"
              >
                <Icon size={18} className="mt-0.5 shrink-0" />
                <span>{text}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {notice && (
          <div
            role="status"
            className={`rounded-2xl border p-4 text-sm font-medium ${notice.kind === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-700"}`}
          >
            {notice.text}
          </div>
        )}

        {signedIn === false && (
          <div className="rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <h2 className="text-xl font-bold">Sign in to place an ad</h2>
            <p className="mt-2 text-sm text-slate-600">
              Use your BQ SQWAD TV account. Your ads account opens with your first ad.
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
            <div className="grid gap-3 sm:grid-cols-5">
              {[
                { label: "Ads balance", value: formatMinorCurrency(balance, currency) },
                { label: "Running ads", value: totals.live.toLocaleString() },
                { label: "Views", value: totals.views.toLocaleString() },
                { label: "Impressions", value: totals.impressions.toLocaleString() },
                { label: "Taps", value: totals.clicks.toLocaleString() },
              ].map(({ label, value }) => (
                <div key={label} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-semibold text-slate-500">{label}</p>
                  <p className="mt-1 text-xl font-black">{value}</p>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-white p-1">
                {(
                  [
                    ["campaigns", `My ads (${campaigns.length})`],
                    ["create", "Create an ad"],
                    ["account", "Ads account"],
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
              {account && (
                <span
                  className={`rounded-full px-3 py-1 text-xs font-bold ${ACCOUNT_STATUS[account.status].style}`}
                >
                  Ads account: {ACCOUNT_STATUS[account.status].label}
                </span>
              )}
            </div>

            {tab === "create" && info && (
              <CreateCampaign
                info={info}
                account={account}
                onCreated={async (submitted, shortMinor) => {
                  setNotice({
                    kind: "ok",
                    text: submitted
                      ? "Your ad was sent for approval. Its budget is reserved in your ads account and you are charged only for views."
                      : `Your ad is saved. Deposit at least ${formatMinorCurrency(shortMinor, currency)} into your ads account, then press "Send for approval".`,
                  });
                  await load();
                  setTab(submitted ? "campaigns" : "account");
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
                onDeposit={() => setTab("account")}
              />
            )}
            {tab === "account" && (
              <AccountPanel
                account={account}
                currency={currency}
                minDeposit={minDeposit}
                ledger={ledger}
                onSaved={async (text) => {
                  setNotice({ kind: "ok", text });
                  await load();
                }}
                onError={(text) => setNotice({ kind: "error", text })}
                onCreateAd={() => setTab("create")}
              />
            )}

            {info && <PriceTable info={info} />}
          </>
        )}
      </main>
    </div>
  );
}

const emptyBusiness = (country: string | null): Business => ({
  accountType: "business",
  businessName: "",
  contactName: "",
  contactEmail: "",
  phone: "",
  address: "",
  city: "",
  country: country ?? "",
  websiteUrl: "",
  privacyPolicyUrl: "",
  termsUrl: "",
  socialUrl: null,
  registrationNumber: null,
  taxId: null,
  idDocumentUrl: null,
  businessDocumentUrl: null,
  arconRegistrationNumber: null,
});

function cleanBusiness(b: Business): Business {
  const opt = (v: string | null) => (v && v.trim() ? v.trim() : null);
  return {
    ...b,
    socialUrl: opt(b.socialUrl),
    registrationNumber: opt(b.registrationNumber),
    taxId: opt(b.taxId),
    idDocumentUrl: opt(b.idDocumentUrl),
    businessDocumentUrl: opt(b.businessDocumentUrl),
    arconRegistrationNumber: opt(b.arconRegistrationNumber),
  };
}

function BusinessForm({
  value,
  onChange,
  locked,
}: {
  value: Business;
  onChange: (b: Business) => void;
  locked?: boolean;
}) {
  const set = <K extends keyof Business>(key: K, v: Business[K]) =>
    onChange({ ...value, [key]: v });
  const text = (
    key: keyof Business,
    label: string,
    hint?: string,
    type = "text",
    upload?: "document",
  ) => (
    <Field label={label} hint={hint}>
      <input
        className={inputClass}
        type={type}
        disabled={locked}
        value={(value[key] as string | null) ?? ""}
        onChange={(e) => set(key, e.target.value as never)}
      />
      {upload && !locked && (
        <AdFileUpload kind={upload} onUploaded={(url) => set(key, url as never)} />
      )}
    </Field>
  );
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Account type">
        <select
          className={inputClass}
          disabled={locked}
          value={value.accountType}
          onChange={(e) => set("accountType", e.target.value as Business["accountType"])}
        >
          <option value="business">Business or organisation</option>
          <option value="individual">Individual</option>
        </select>
      </Field>
      {text("businessName", "Business or brand name")}
      {text("contactName", "Contact person")}
      {text("contactEmail", "Contact email", undefined, "email")}
      {text("phone", "Phone number", "Include the country code, e.g. +234…")}
      {text("address", "Business address")}
      {text("city", "City")}
      {text("country", "Country code", "Two letters, e.g. NG, GH, US")}
      {text("websiteUrl", "Website", "https://… — we check that it is real")}
      {text("privacyPolicyUrl", "Privacy policy link", "On your own website")}
      {text("termsUrl", "Terms and conditions link", "On your own website")}
      {text("socialUrl", "Social media page (optional)")}
      {text(
        "registrationNumber",
        "Business registration number (e.g. CAC RC/BN)",
        "Required for businesses",
      )}
      {text("taxId", "Tax ID / TIN (optional)")}
      {text(
        "businessDocumentUrl",
        "Registration certificate",
        "Upload a PDF or image, or paste an https link",
        "text",
        "document",
      )}
      {text(
        "idDocumentUrl",
        "Contact person's ID",
        "Upload it or paste an https link; only BQ SQWAD reviewers can open it",
        "text",
        "document",
      )}
      {text("arconRegistrationNumber", "ARCON practitioner/agency number (if any)")}
    </div>
  );
}

function AccountPanel({
  account,
  currency,
  minDeposit,
  ledger,
  onSaved,
  onError,
  onCreateAd,
}: {
  account: Account | null;
  currency: string;
  minDeposit: number | null;
  ledger: LedgerRow[];
  onSaved: (text: string) => Promise<void>;
  onError: (text: string) => void;
  onCreateAd: () => void;
}) {
  const digits = digitsFor(currency);
  const minMajor = minDeposit !== null ? minDeposit / 10 ** digits : null;
  const [amount, setAmount] = useState(minMajor ? String(minMajor) : "");
  const [business, setBusiness] = useState<Business>(account?.business ?? emptyBusiness(null));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (account?.business) setBusiness(account.business);
  }, [account?.business]);
  useEffect(() => {
    if (minMajor && !amount) setAmount(String(minMajor));
  }, [minMajor, amount]);

  if (!account) {
    return (
      <Card title="Ads account" icon={Wallet}>
        <p className="text-sm text-slate-600">
          Your ads account opens automatically when you create your first ad. It keeps your ad money
          separate from your viewing wallet.
        </p>
        <button
          type="button"
          onClick={onCreateAd}
          className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-700 px-5 font-bold text-white hover:bg-blue-800"
        >
          <PlusCircle size={16} /> Create my first ad
        </button>
      </Card>
    );
  }

  const deposit = async () => {
    const major = Number(amount);
    if (!Number.isFinite(major) || major <= 0) return onError("Enter an amount to deposit.");
    const amountMinor = Math.round(major * 10 ** digits);
    if (minDeposit !== null && amountMinor < minDeposit) {
      return onError(`The smallest deposit is ${formatMinorCurrency(minDeposit, currency)}.`);
    }
    setBusy(true);
    try {
      const response = await authedFetch("/api/public/v1/advertise/account/deposit", {
        method: "POST",
        body: JSON.stringify({ amountMinor }),
      });
      if (!response.ok) return onError(await readError(response));
      const body = (await response.json()) as { authorizationUrl: string };
      window.location.href = body.authorizationUrl;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      const response = await authedFetch("/api/public/v1/advertise/account", {
        method: "PUT",
        body: JSON.stringify({ business: cleanBusiness(business) }),
      });
      if (!response.ok) return onError(await readError(response));
      await onSaved("Business details saved. BQ SQWAD will check them and verify your account.");
    } finally {
      setBusy(false);
    }
  };

  const locked = account.status === "VERIFIED" || account.status === "SUSPENDED";
  return (
    <div className="space-y-6">
      <Card title="Ads account balance" icon={Wallet}>
        <p className="text-4xl font-black">
          {formatMinorCurrency(account.balanceMinor, account.currency)}
        </p>
        <p className="mt-1 text-sm text-slate-500">
          Total deposited: {formatMinorCurrency(account.totalDepositedMinor, account.currency)}.
          Money for each ad is reserved when you send it for approval; unused money comes back here
          when the ad stops, ends or is not approved.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <Field
            label={`Deposit amount (${account.currency})`}
            hint={
              minDeposit !== null
                ? `Minimum ${formatMinorCurrency(minDeposit, account.currency)} (about US$1)`
                : undefined
            }
          >
            <input
              className={`${inputClass} w-48`}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
            />
          </Field>
          <button
            type="button"
            disabled={busy || account.status === "SUSPENDED"}
            onClick={() => void deposit()}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-700 px-5 font-bold text-white hover:bg-blue-800 disabled:opacity-60"
          >
            <Wallet size={16} /> Deposit with Paystack
          </button>
        </div>
      </Card>

      <Card
        title="Business verification"
        icon={Building2}
        action={
          <span
            className={`rounded-full px-3 py-1 text-xs font-bold ${ACCOUNT_STATUS[account.status].style}`}
          >
            {ACCOUNT_STATUS[account.status].label}
          </span>
        }
      >
        {account.reviewNote && account.status !== "VERIFIED" && (
          <p className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">
            Note from BQ SQWAD: {account.reviewNote}
          </p>
        )}
        {account.verificationCode && account.status !== "VERIFIED" && (
          <div className="mb-4 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm">
            <p className="font-bold text-blue-900">Prove you own your website</p>
            <p className="mt-1 text-blue-900/80">
              Put this code on your website's home page, or in a file at{" "}
              <code>/.well-known/bqsqwad-ads.txt</code>:
            </p>
            <code className="mt-2 block break-all rounded-lg bg-white px-3 py-2 font-mono text-xs">
              {account.verificationCode}
            </code>
          </div>
        )}
        <BusinessForm value={business} onChange={setBusiness} locked={locked} />
        {!locked && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void save()}
            className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-700 px-5 font-bold text-white hover:bg-blue-800 disabled:opacity-60"
          >
            <BadgeCheck size={16} /> Save and send for verification
          </button>
        )}
      </Card>

      <Card title="Money history" icon={Clock}>
        {ledger.length === 0 ? (
          <p className="text-sm text-slate-500">No deposits or charges yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <tbody>
              {ledger.map((row) => (
                <tr key={row.id} className="border-t border-slate-100">
                  <td className="py-2 text-slate-500">
                    {row.createdAt ? new Date(row.createdAt).toLocaleString() : ""}
                  </td>
                  <td className="py-2">{row.description}</td>
                  <td
                    className={`py-2 text-right font-semibold ${row.amountMinor < 0 ? "text-red-700" : "text-emerald-700"}`}
                  >
                    {row.amountMinor > 0 ? "+" : ""}
                    {formatMinorCurrency(row.amountMinor, row.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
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
  arconCertificateNumber: "",
  worldwide: false,
  countries: [] as string[],
  viewsTarget: 1_000,
  durationDays: 30,
  web: true,
  android: true,
  acceptTerms: false,
};

function CreateCampaign({
  info,
  account,
  onCreated,
  onError,
}: {
  info: PricesResponse;
  account: Account | null;
  onCreated: (submitted: boolean, shortMinor: number) => Promise<void>;
  onError: (text: string) => void;
}) {
  const [form, setForm] = useState(() => ({
    ...emptyForm,
    viewsTarget: Math.max(info.minViews, 1_000),
    countries:
      info.yourCountry && info.countries[info.yourCountry]?.enabled !== false
        ? [info.yourCountry]
        : [],
  }));
  const [business, setBusiness] = useState<Business>(emptyBusiness(info.yourCountry));
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [addCode, setAddCode] = useState("");
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const needsBusiness = !account;
  const countries = form.worldwide ? [] : form.countries;
  const needsArcon = !form.worldwide && form.countries.includes("NG");
  const openCountries = useMemo(
    () =>
      Object.entries(info.countries)
        .filter(([, row]) => row.enabled)
        .map(([code]) => code)
        .sort((a, b) => countryName(a).localeCompare(countryName(b))),
    [info.countries],
  );

  useEffect(() => {
    let alive = true;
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
        if (!alive) return;
        if (response.ok) {
          setQuote((await response.json()) as Quote);
          setQuoteError(null);
        } else setQuoteError(await readError(response));
      } catch {
        if (alive) setQuoteError("Could not work out the price.");
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.format, form.viewsTarget, form.worldwide, form.countries.join(",")]);

  const submit = async () => {
    if (!form.acceptTerms) return onError("Please accept the advertising rules.");
    if (!form.web && !form.android) return onError("Choose the website, the app, or both.");
    if (!form.worldwide && form.countries.length === 0)
      return onError("Pick at least one country.");
    setSaving(true);
    try {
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
          arconCertificateNumber: form.arconCertificateNumber || null,
          targetCountries: countries,
          viewsTarget: form.viewsTarget,
          durationDays: form.durationDays,
          platforms: [...(form.web ? ["web"] : []), ...(form.android ? ["android"] : [])],
          business: needsBusiness ? cleanBusiness(business) : null,
          acceptTerms: true,
        }),
      });
      if (!response.ok) return onError(await readError(response));
      const body = (await response.json()) as { submitted: boolean; needsDepositMinor: number };
      await onCreated(body.submitted, body.needsDepositMinor);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {needsBusiness && (
        <Card title="1. Your business (opens your ads account)" icon={Building2}>
          <p className="mb-4 text-sm text-slate-600">
            BQ SQWAD checks every advertiser before their ads run. Your website, privacy policy and
            terms must be real and on your own website.
          </p>
          <BusinessForm value={business} onChange={setBusiness} />
        </Card>
      )}

      <Card title={`${needsBusiness ? "2" : "1"}. Your ad`} icon={Megaphone}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Ad type">
            <div className="grid grid-cols-2 gap-2">
              {(["banner", "video"] as const).map((format) => (
                <button
                  key={format}
                  type="button"
                  onClick={() => set("format", format)}
                  className={`min-h-11 rounded-xl border text-sm font-bold ${form.format === format ? "border-blue-700 bg-blue-50 text-blue-800" : "border-slate-300 bg-white"}`}
                >
                  {format === "banner" ? "Banner (web + app)" : "Video (pop-up + banner)"}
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
              {info.categories.map((c) => (
                <option key={c} value={c}>
                  {c.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Ad title">
            <input
              className={inputClass}
              value={form.title}
              onChange={(e) => set("title", e.target.value)}
            />
          </Field>
          <Field label="Brand name shown on the ad">
            <input
              className={inputClass}
              value={form.advertiserName}
              onChange={(e) => set("advertiserName", e.target.value)}
            />
          </Field>
          <Field
            label={form.format === "video" ? "Poster image link" : "Banner image link"}
            hint="Upload a JPG, PNG or WebP, or paste an https link. Wide images (about 1200×300) look best."
          >
            <input
              className={inputClass}
              value={form.creativeUrl}
              onChange={(e) => set("creativeUrl", e.target.value)}
            />
            <AdFileUpload kind="image" onUploaded={(url) => set("creativeUrl", url)} />
          </Field>
          {form.format === "video" && (
            <Field
              label="Video"
              hint="Upload an MP4 (5–60 seconds, up to 300 MB), or paste an https link."
            >
              <input
                className={inputClass}
                value={form.videoUrl}
                onChange={(e) => set("videoUrl", e.target.value)}
              />
              <AdFileUpload
                kind="video"
                label="Upload video"
                onUploaded={(url) => set("videoUrl", url)}
              />
            </Field>
          )}
          <Field label="Where a tap goes" hint="Your website, shop or app page (https)">
            <input
              className={inputClass}
              value={form.clickUrl}
              onChange={(e) => set("clickUrl", e.target.value)}
            />
          </Field>
          <Field label="Privacy policy link">
            <input
              className={inputClass}
              value={form.privacyPolicyUrl}
              onChange={(e) => set("privacyPolicyUrl", e.target.value)}
            />
          </Field>
          <Field label="Terms and conditions link">
            <input
              className={inputClass}
              value={form.termsUrl}
              onChange={(e) => set("termsUrl", e.target.value)}
            />
          </Field>
        </div>
        {form.creativeUrl.startsWith("https://") && (
          <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200">
            <p className="bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-500">Preview</p>
            {form.format === "video" && form.videoUrl.startsWith("https://") ? (
              <video
                src={form.videoUrl}
                poster={form.creativeUrl}
                className="h-40 w-full object-cover"
                muted
                autoPlay
                loop
                playsInline
              />
            ) : (
              <img
                src={form.creativeUrl}
                alt=""
                className="h-32 w-full object-cover"
                referrerPolicy="no-referrer"
              />
            )}
          </div>
        )}
      </Card>

      <Card title={`${needsBusiness ? "3" : "2"}. Countries, views and days`} icon={Globe2}>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={form.worldwide}
            onChange={(e) => set("worldwide", e.target.checked)}
          />
          Show in every open country
        </label>
        {!form.worldwide && (
          <div className="mt-3">
            <div className="flex flex-wrap gap-2">
              {openCountries.map((code) => {
                const on = form.countries.includes(code);
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() =>
                      set(
                        "countries",
                        on ? form.countries.filter((c) => c !== code) : [...form.countries, code],
                      )
                    }
                    className={`rounded-full border px-3 py-1 text-sm font-semibold ${on ? "border-blue-700 bg-blue-700 text-white" : "border-slate-300 bg-white"}`}
                  >
                    {countryName(code)}
                  </button>
                );
              })}
              {form.countries
                .filter((code) => !openCountries.includes(code))
                .map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() =>
                      set(
                        "countries",
                        form.countries.filter((c) => c !== code),
                      )
                    }
                    className="rounded-full border border-blue-700 bg-blue-700 px-3 py-1 text-sm font-semibold text-white"
                  >
                    {countryName(code)} ✕
                  </button>
                ))}
            </div>
            <div className="mt-3 flex gap-2">
              <input
                className={`${inputClass} w-40`}
                placeholder="Other: e.g. FR"
                value={addCode}
                maxLength={2}
                onChange={(e) => setAddCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))}
              />
              <button
                type="button"
                onClick={() => {
                  if (addCode.length === 2 && !form.countries.includes(addCode))
                    set("countries", [...form.countries, addCode]);
                  setAddCode("");
                }}
                className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold"
              >
                Add country
              </button>
            </div>
          </div>
        )}
        {form.worldwide && (
          <p className="mt-2 text-xs text-slate-500">
            Without an ARCON certificate, worldwide ads are never shown in Nigeria.
          </p>
        )}
        {(needsArcon || form.worldwide) && (
          <div className="mt-4 grid gap-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:grid-cols-2">
            <p className="text-sm font-semibold text-amber-900 sm:col-span-2">
              Ads shown in Nigeria need an ARCON Certificate of Approval to Advertise for this ad.
            </p>
            <Field label="ARCON certificate number">
              <input
                className={inputClass}
                value={form.arconCertificateNumber}
                onChange={(e) => set("arconCertificateNumber", e.target.value)}
              />
            </Field>
            <Field label="Certificate" hint="Upload the PDF or image, or paste an https link">
              <input
                className={inputClass}
                value={form.arconCertificateUrl}
                onChange={(e) => set("arconCertificateUrl", e.target.value)}
              />
              <AdFileUpload
                kind="document"
                label="Upload certificate"
                onUploaded={(url) => set("arconCertificateUrl", url)}
              />
            </Field>
          </div>
        )}
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <Field
            label="Total views"
            hint={`Counted across all your countries together. Minimum ${info.minViews.toLocaleString()}.`}
          >
            <input
              className={inputClass}
              type="number"
              min={info.minViews}
              step={1000}
              value={form.viewsTarget}
              onChange={(e) => set("viewsTarget", Math.max(0, Math.round(Number(e.target.value))))}
            />
          </Field>
          <Field
            label="Run for (days)"
            hint={`The ad disappears after this many days, or when the views are used. Up to ${info.maxDurationDays}.`}
          >
            <input
              className={inputClass}
              type="number"
              min={1}
              max={info.maxDurationDays}
              value={form.durationDays}
              onChange={(e) => set("durationDays", Math.max(1, Math.round(Number(e.target.value))))}
            />
          </Field>
          <Field label="Show on">
            <div className="flex min-h-11 items-center gap-4 text-sm font-semibold">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.web}
                  onChange={(e) => set("web", e.target.checked)}
                />{" "}
                Website
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.android}
                  onChange={(e) => set("android", e.target.checked)}
                />{" "}
                Android app
              </label>
            </div>
          </Field>
        </div>
        <div className="mt-5 rounded-2xl bg-slate-50 p-4 text-sm">
          {quoteError && <p className="text-red-700">{quoteError}</p>}
          {quote && !quoteError && (
            <>
              <p>
                Budget to reserve:{" "}
                <strong>{formatMinorCurrency(quote.holdMinor, quote.currency)}</strong> for{" "}
                {form.viewsTarget.toLocaleString()} views. Each view is charged at its viewer's
                country price; anything not used comes back to your ads account.
              </p>
              <p
                className={`mt-1 font-semibold ${quote.enoughBalance ? "text-emerald-700" : "text-orange-700"}`}
              >
                Ads balance: {formatMinorCurrency(quote.balanceMinor, quote.currency)}
                {quote.enoughBalance
                  ? " — enough to send this ad for approval now."
                  : ` — deposit ${formatMinorCurrency(quote.shortMinor, quote.currency)} more after saving to send it for approval.`}
              </p>
            </>
          )}
        </div>
        <label className="mt-4 flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={form.acceptTerms}
            onChange={(e) => set("acceptTerms", e.target.checked)}
          />
          <span>
            My ad is honest, I own the rights to it, and it follows the BQ SQWAD advertising rules
            (no gambling, alcohol, tobacco, adult or misleading content). BQ SQWAD may reject or
            stop it.
          </span>
        </label>
        <button
          type="button"
          disabled={saving}
          onClick={() => void submit()}
          className="mt-5 inline-flex min-h-12 items-center gap-2 rounded-xl bg-blue-700 px-6 font-bold text-white hover:bg-blue-800 disabled:opacity-60"
        >
          <Send size={16} /> {saving ? "Saving…" : "Create ad"}
        </button>
      </Card>
    </div>
  );
}

function CampaignList({
  campaigns,
  onChanged,
  onError,
  onDeposit,
}: {
  campaigns: Campaign[];
  onChanged: (text: string) => Promise<void>;
  onError: (text: string) => void;
  onDeposit: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (campaign: Campaign, action: "stop" | "submit") => {
    if (
      action === "stop" &&
      !window.confirm(
        "Stop this ad? It disappears now and the unused money returns to your ads account.",
      )
    )
      return;
    setBusy(campaign.id);
    try {
      const response = await authedFetch(
        `/api/public/v1/advertise/campaigns/${campaign.id}/${action}`,
        { method: "POST" },
      );
      if (!response.ok) return onError(await readError(response));
      await onChanged(
        action === "stop"
          ? "Ad stopped. You will not be charged again, and the unused money is back in your ads account."
          : "Ad sent for approval. Its budget is reserved in your ads account.",
      );
    } finally {
      setBusy(null);
    }
  };
  if (campaigns.length === 0) {
    return (
      <p className="rounded-3xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
        You have no ads yet.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      {campaigns.map((campaign) => (
        <article
          key={campaign.id}
          className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <img
                src={campaign.creativeUrl}
                alt=""
                className="h-14 w-24 rounded-lg object-cover"
                referrerPolicy="no-referrer"
              />
              <div>
                <h3 className="font-black">{campaign.title}</h3>
                <p className="text-xs text-slate-500">
                  {campaign.format === "video"
                    ? "Video"
                    : campaign.format === "promo"
                      ? "Title promotion"
                      : "Banner"}{" "}
                  ·{" "}
                  {campaign.territoryCodes.length
                    ? campaign.territoryCodes.map(countryName).join(", ")
                    : "All open countries"}
                </p>
                {campaign.lastViewAt && (
                  <p className="text-xs text-slate-400">
                    Last view: {new Date(campaign.lastViewAt).toLocaleString()}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`rounded-full px-3 py-1 text-xs font-bold ${STATUS_STYLE[campaign.status] ?? ""}`}
              >
                {STATUS_LABEL[campaign.status] ?? campaign.status}
              </span>
              {campaign.status === "AWAITING_FUNDS" && (
                <>
                  <button
                    type="button"
                    onClick={onDeposit}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold"
                  >
                    Deposit
                  </button>
                  <button
                    type="button"
                    disabled={busy === campaign.id}
                    onClick={() => void act(campaign, "submit")}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                  >
                    <Send size={14} /> Send for approval
                  </button>
                </>
              )}
              {["AWAITING_FUNDS", "PENDING_REVIEW", "ACTIVE", "PAUSED"].includes(
                campaign.status,
              ) && (
                <button
                  type="button"
                  disabled={busy === campaign.id}
                  onClick={() => void act(campaign, "stop")}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-60"
                >
                  <StopCircle size={14} /> Stop
                </button>
              )}
            </div>
          </div>
          {campaign.reviewNote && (
            <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm">
              Note from BQ SQWAD: {campaign.reviewNote}
            </p>
          )}
          {campaign.status === "AWAITING_FUNDS" && campaign.budgetRequiredMinor ? (
            <p className="mt-3 text-sm text-orange-700">
              Needs {formatMinorCurrency(campaign.budgetRequiredMinor, campaign.currency)} in your
              ads account.
            </p>
          ) : null}
          <div className="mt-4">
            <CampaignStats campaign={campaign} />
          </div>
        </article>
      ))}
    </div>
  );
}

function PriceTable({ info }: { info: PricesResponse }) {
  const rows = Object.entries(info.countries)
    .filter(([, row]) => row.enabled)
    .sort((a, b) => countryName(a[0]).localeCompare(countryName(b[0])));
  const money = (v: number | null) => (v === null ? "—" : formatMinorCurrency(v, info.currency));
  return (
    <Card title={`Prices per 1,000 views (in ${info.currency})`} icon={BarChart3}>
      {!info.converted && (
        <p className="mb-3 text-xs text-amber-700">
          Exchange rates are updating; some prices may show as “—”.
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="py-1 font-semibold">Country</th>
              <th className="py-1 font-semibold">Banner</th>
              <th className="py-1 font-semibold">Video</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([code, row]) => (
              <tr
                key={code}
                className={`border-t border-slate-100 ${code === info.yourCountry ? "font-semibold" : ""}`}
              >
                <td className="py-1.5">{countryName(code)}</td>
                <td className="py-1.5">{money(row.bannerPer1000Minor)}</td>
                <td className="py-1.5">{money(row.videoPer1000Minor)}</td>
              </tr>
            ))}
            {info.otherCountries.enabled && (
              <tr className="border-t border-slate-100 text-slate-500">
                <td className="py-1.5">Every other country</td>
                <td className="py-1.5">{money(info.otherCountries.bannerPer1000Minor)}</td>
                <td className="py-1.5">{money(info.otherCountries.videoPer1000Minor)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        A view is counted when at least half of your ad is on screen. The same person is counted
        again only after a break, and a few times a day at most, so you never pay for repeats.
      </p>
    </Card>
  );
}
