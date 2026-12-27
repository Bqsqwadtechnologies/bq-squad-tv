import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, Ban, Globe, PlusCircle, RotateCcw, Search, XCircle } from "lucide-react";
import { formatMinorCurrency } from "@/lib/format-money";
import { getActiveWebIdToken, getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";
import { countryName } from "./campaign-ui";
import { NumberInput } from "@/components/NumberInput";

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
const newRequestId = () =>
  `zc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

type WebsiteCheck = {
  checkedAt: string;
  websiteReachable: boolean;
  codeFound: boolean;
  privacyReachable: boolean;
  termsReachable: boolean;
  notes: string[];
};
type Account = {
  uid: string;
  status: "PENDING_VERIFICATION" | "VERIFIED" | "REJECTED" | "SUSPENDED";
  kind: string;
  currency: string;
  balanceMinor: number;
  totalDepositedMinor: number;
  email: string | null;
  business: Record<string, string | null> | null;
  verificationCode: string | null;
  websiteCheck: WebsiteCheck | null;
  reviewNote: string | null;
  createdAt: string | null;
};

const STATUS: Record<Account["status"], string> = {
  PENDING_VERIFICATION: "bg-amber-100 text-amber-800",
  VERIFIED: "bg-emerald-100 text-emerald-800",
  REJECTED: "bg-red-100 text-red-700",
  SUSPENDED: "bg-red-100 text-red-700",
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
    error?: string | { message?: string };
    message?: string;
  };
  if (!response.ok) {
    const reason = typeof body.error === "string" ? body.error : body.error?.message;
    throw new Error(reason || body.message || "The request failed.");
  }
  return body;
}

const FIELDS: Array<[string, string, boolean?]> = [
  ["accountType", "Type"],
  ["businessName", "Business"],
  ["contactName", "Contact"],
  ["contactEmail", "Email"],
  ["phone", "Phone"],
  ["address", "Address"],
  ["city", "City"],
  ["country", "Country"],
  ["registrationNumber", "Registration no."],
  ["taxId", "Tax ID"],
  ["arconRegistrationNumber", "ARCON no."],
  ["websiteUrl", "Website", true],
  ["privacyPolicyUrl", "Privacy policy", true],
  ["termsUrl", "Terms", true],
  ["socialUrl", "Social page", true],
  ["businessDocumentUrl", "Registration certificate", true],
  ["idDocumentUrl", "Contact ID", true],
];

/** Zillionaire: check and verify the businesses behind BQ SQWAD Ads accounts. */
export function AdAccountsPanel({
  onDone,
  onError,
}: {
  onDone: (t: string) => void;
  onError: (t: string) => void;
}) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [filter, setFilter] = useState<Account["status"] | "ALL">("PENDING_VERIFICATION");
  const [query, setQuery] = useState("");
  const load = useCallback(async () => {
    try {
      const body = (await api("/api/public/v1/zillionaire/ads/accounts")) as unknown as {
        accounts: Account[];
      };
      setAccounts(body.accounts);
    } catch (error) {
      onError((error as Error).message);
    }
  }, [onError]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!accounts) return <p className="text-sm text-muted-foreground">Loading advertisers…</p>;
  const q = query.trim().toLowerCase();
  const byStatus = filter === "ALL" || q ? accounts : accounts.filter((a) => a.status === filter);
  const shown = q
    ? byStatus.filter((a) =>
        [
          a.uid,
          a.email,
          a.business?.["businessName"],
          a.business?.["contactEmail"],
          a.business?.["contactName"],
          a.business?.["phone"],
        ]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q)),
      )
    : byStatus;
  return (
    <div className="space-y-4">
      <label className="flex items-center gap-2 rounded-xl border border-border bg-card px-3">
        <Search size={16} className="text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find an ads account by email, business, phone or account ID"
          className="min-h-10 w-full bg-transparent text-sm outline-none"
          aria-label="Find an ads account"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {(["PENDING_VERIFICATION", "VERIFIED", "REJECTED", "SUSPENDED", "ALL"] as const).map(
          (value) => (
            <button
              key={value}
              type="button"
              onClick={() => setFilter(value)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-bold ${filter === value ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card"}`}
            >
              {value === "ALL" ? "All" : value.replace("_", " ").toLowerCase()} (
              {value === "ALL"
                ? accounts.length
                : accounts.filter((a) => a.status === value).length}
              )
            </button>
          ),
        )}
      </div>
      {shown.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          No advertisers here.
        </div>
      )}
      {shown.map((account) => (
        <AccountCard
          key={account.uid}
          account={account}
          onChanged={async (t) => {
            onDone(t);
            await load();
          }}
          onError={onError}
        />
      ))}
    </div>
  );
}

function AccountCard({
  account,
  onChanged,
  onError,
}: {
  account: Account;
  onChanged: (t: string) => Promise<void>;
  onError: (t: string) => void;
}) {
  const [note, setNote] = useState(account.reviewNote ?? "");
  const [busy, setBusy] = useState(false);
  const [credit, setCredit] = useState<number | null>(null);
  const [creditReason, setCreditReason] = useState("");
  const [creditId, setCreditId] = useState(newRequestId);
  const addMoney = async () => {
    if (!credit || credit <= 0) return onError("Enter an amount to add.");
    if (creditReason.trim().length < 3) return onError("Say why you are adding this money.");
    const amountMinor = Math.round(credit * 10 ** digitsFor(account.currency));
    const shown = formatMinorCurrency(amountMinor, account.currency);
    if (!window.confirm(`Add ${shown} to this ads account?`)) return;
    setBusy(true);
    try {
      await api(`/api/public/v1/zillionaire/ads/accounts/${encodeURIComponent(account.uid)}`, {
        method: "POST",
        body: JSON.stringify({
          action: "credit",
          amountMinor,
          requestId: creditId,
          note: creditReason.trim(),
        }),
      });
      setCredit(null);
      setCreditReason("");
      setCreditId(newRequestId());
      await onChanged(`${shown} added to the ads account.`);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const act = async (action: "check_website" | "verify" | "reject" | "suspend" | "reinstate") => {
    setBusy(true);
    try {
      await api(`/api/public/v1/zillionaire/ads/accounts/${encodeURIComponent(account.uid)}`, {
        method: "POST",
        body: JSON.stringify({ action, note: note.trim() || null }),
      });
      await onChanged(
        {
          check_website: "Website check finished.",
          verify: "Advertiser verified. Their ads can now be approved.",
          reject: "Advertiser not verified. They were told why.",
          suspend: "Advertiser suspended.",
          reinstate: "Advertiser sent back for verification.",
        }[action],
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const b = account.business;
  const check = account.websiteCheck;
  const tick = (ok: boolean, label: string) => (
    <span
      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${ok ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-700"}`}
    >
      {ok ? "✓" : "✗"} {label}
    </span>
  );
  return (
    <article className="rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-bold">{b?.["businessName"] ?? account.email ?? account.uid}</h3>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS[account.status]}`}>
          {account.status.replace("_", " ").toLowerCase()}
        </span>
        {account.kind === "producer" && (
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs">Producer</span>
        )}
        <span className="ml-auto text-sm">
          Balance <strong>{formatMinorCurrency(account.balanceMinor, account.currency)}</strong>
          <span className="text-xs text-muted-foreground">
            {" "}
            · deposited {formatMinorCurrency(account.totalDepositedMinor, account.currency)}
          </span>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {account.email} · opened{" "}
        {account.createdAt ? new Date(account.createdAt).toLocaleDateString() : "—"} · code{" "}
        <code>{account.verificationCode}</code>
      </p>
      {b ? (
        <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {FIELDS.map(([key, label, isLink]) => {
            const value = b[key];
            if (!value) return null;
            return (
              <div key={key} className="flex gap-2">
                <dt className="w-36 shrink-0 text-muted-foreground">{label}</dt>
                <dd className="min-w-0 truncate">
                  {isLink ? (
                    <a
                      href={value}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary underline"
                    >
                      {value}
                    </a>
                  ) : key === "country" ? (
                    countryName(value)
                  ) : (
                    value
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          No business details (producer promoting their own titles).
        </p>
      )}
      {check && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {tick(check.websiteReachable, "Website opens")}
          {tick(check.codeFound, "Verification code found")}
          {tick(check.privacyReachable, "Privacy policy opens")}
          {tick(check.termsReachable, "Terms open")}
          <span className="text-xs text-muted-foreground">
            checked {new Date(check.checkedAt).toLocaleString()}
          </span>
          {check.notes.length > 0 && (
            <p className="w-full text-xs text-amber-700">{check.notes.join(" ")}</p>
          )}
        </div>
      )}
      <div className="mt-3 rounded-xl border border-border bg-muted/30 p-3">
        <p className="text-sm font-semibold">Add money to this ads account</p>
        <p className="text-xs text-muted-foreground">
          For bank transfers or credits agreed outside Paystack. Amount is in {account.currency}. It
          shows in the advertiser&apos;s history and the audit log.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <NumberInput
            aria-label={`Amount in ${account.currency}`}
            placeholder={`Amount (${account.currency})`}
            min={0}
            step="0.01"
            value={credit}
            onValueChange={setCredit}
            onClear={() => setCredit(null)}
            className="min-h-10 w-40 rounded-xl border border-border bg-background px-3 text-sm"
          />
          <input
            value={creditReason}
            onChange={(e) => setCreditReason(e.target.value)}
            maxLength={300}
            placeholder="Reason (e.g. bank transfer ref 1234)"
            className="min-h-10 min-w-56 flex-1 rounded-xl border border-border bg-background px-3 text-sm"
          />
          <button
            type="button"
            disabled={busy || !credit || creditReason.trim().length < 3}
            onClick={() => void addMoney()}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50"
          >
            <PlusCircle size={16} /> Add money
          </button>
        </div>
      </div>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={2}
        maxLength={500}
        placeholder="Note to the advertiser (required to reject or suspend)"
        className="mt-3 w-full rounded-xl border border-border bg-background p-2 text-sm"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        {b && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("check_website")}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold disabled:opacity-50"
          >
            <Globe size={16} /> Check website now
          </button>
        )}
        {account.status !== "VERIFIED" && account.status !== "SUSPENDED" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("verify")}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-bold text-white disabled:opacity-50"
          >
            <BadgeCheck size={16} /> Verify advertiser
          </button>
        )}
        {account.status === "PENDING_VERIFICATION" && (
          <button
            type="button"
            disabled={busy || note.trim().length < 3}
            onClick={() => void act("reject")}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-red-300 px-4 text-sm font-bold text-red-600 disabled:opacity-50"
          >
            <XCircle size={16} /> Not verified
          </button>
        )}
        {account.status !== "SUSPENDED" && (
          <button
            type="button"
            disabled={busy || note.trim().length < 3}
            onClick={() => void act("suspend")}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-red-300 px-4 text-sm font-semibold text-red-600 disabled:opacity-50"
          >
            <Ban size={16} /> Suspend
          </button>
        )}
        {(account.status === "SUSPENDED" ||
          account.status === "REJECTED" ||
          account.status === "VERIFIED") && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("reinstate")}
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold disabled:opacity-50"
          >
            <RotateCcw size={16} /> Send back to verification
          </button>
        )}
      </div>
    </article>
  );
}
