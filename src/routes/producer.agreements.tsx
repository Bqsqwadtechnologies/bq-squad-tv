import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Download, FileSignature, Link2 } from "lucide-react";
import { ConsolePageGuard } from "@/components/ConsolePageGuard";
import { ConsoleShell } from "@/components/ConsoleShell";
import type { ConsoleAccount } from "@/components/ConsoleShell";
import { AgreementSignBox } from "@/components/producer/AgreementSignBox";
import { AgreementText } from "@/components/producer/AgreementPicker";
import {
  downloadAgreementPdf,
  fetchAgreements,
  postAgreementAction,
  type AgreementsState,
} from "@/lib/agreements/client";

export const Route = createFileRoute("/producer/agreements")({
  component: ProducerAgreementsRoute,
  head: () => ({
    meta: [
      { title: "Agreements | BQ SQWAD TV Producer" },
      {
        name: "description",
        content: "Sign and download your BQ SQWAD TV licence agreement.",
      },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

function ProducerAgreementsRoute() {
  return (
    <ConsolePageGuard role="producer">
      {({ token, account, onLock }) => (
        <AgreementsScreen token={token} account={account} {...(onLock ? { onLock } : {})} />
      )}
    </ConsolePageGuard>
  );
}

function AgreementsScreen({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ConsoleAccount;
  onLock?: () => void;
}) {
  const [state, setState] = useState<AgreementsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoading(true);
    try {
      setError(null);
      setState(await fetchAgreements(token));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your agreements.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function download(id: string) {
    try {
      await downloadAgreementPdf(token, id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed.");
    }
  }

  async function signMaster(typedName: string) {
    setBusy(true);
    setError(null);
    try {
      const { agreement } = await postAgreementAction(token, {
        action: "sign_master",
        typedName,
        accept: true,
      });
      setNotice("Signed. Your PDF copy is downloading.");
      await download(agreement.agreementId);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Signing failed.");
    } finally {
      setBusy(false);
    }
  }

  async function attach(assetId: string) {
    setBusy(true);
    setError(null);
    try {
      await postAgreementAction(token, { action: "attach", assetId });
      setNotice("Your Master Licence Agreement is now attached to that title.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not attach the agreement.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConsoleShell
      consoleType="producer"
      title="Agreements"
      tagline="Your licence agreement with BQ SQWAD TV"
      account={account}
      activePath="/producer/agreements"
      {...(onLock ? { onLock } : {})}
      onRefresh={load}
      isRefreshing={loading}
    >
      <div className="space-y-6">
        {error && (
          <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        {notice && (
          <p className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
            {notice}
          </p>
        )}
        {!state && loading && <p className="text-sm text-muted-foreground">Loading…</p>}

        {state && !state.kycApproved && (
          <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-800">
            <p className="font-bold">Verification needed first</p>
            <p className="mt-1">{state.kycMessage}</p>
            <Link to="/producer" hash="verification" className="mt-2 inline-block underline">
              Go to verification
            </Link>
          </section>
        )}

        {state?.kycApproved && (
          <section className="rounded-2xl border border-border bg-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-lg font-bold">
                <FileSignature className="h-5 w-5 text-primary" /> Master Licence Agreement
              </h2>
              {state.masterSigned && state.master && (
                <span className="inline-flex items-center gap-1 text-sm font-semibold text-emerald-600">
                  <CheckCircle2 className="h-4 w-4" /> Signed{" "}
                  {new Date(state.master.signedAt).toLocaleDateString()}
                </span>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              It was filled in automatically from your verified{" "}
              {state.partyKind === "company" ? "company" : "personal"} details. It covers every
              title you upload unless you add a separate movie agreement on the upload page.
            </p>
            {state.preview && <AgreementText doc={state.preview} />}
            {state.masterSigned && state.master ? (
              <button
                type="button"
                onClick={() => void download(state.master!.agreementId)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-muted"
              >
                <Download className="h-4 w-4" /> Download signed PDF
              </button>
            ) : (
              <>
                {state.needsNewVersion && (
                  <p className="text-sm font-semibold text-amber-700">
                    There is a new version. Sign it to keep submitting titles.
                  </p>
                )}
                <AgreementSignBox
                  expectedNames={state.signatureNames}
                  busy={busy}
                  label="Accept and sign"
                  onSign={(n) => void signMaster(n)}
                />
              </>
            )}
          </section>
        )}

        {state && state.masterSigned && state.titlesWithoutAgreement.length > 0 && (
          <section className="rounded-2xl border border-border bg-card p-5 space-y-3">
            <h2 className="text-lg font-bold">Titles without an agreement</h2>
            <p className="text-sm text-muted-foreground">
              These titles were uploaded before agreements existed. Live titles stay live, but new
              approvals need an agreement attached.
            </p>
            <ul className="divide-y divide-border">
              {state.titlesWithoutAgreement.map((t) => (
                <li
                  key={t.assetId}
                  className="flex items-center justify-between gap-2 py-2 text-sm"
                >
                  <span className="min-w-0 truncate">
                    {t.title} <span className="text-xs text-muted-foreground">({t.status})</span>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void attach(t.assetId)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-50"
                  >
                    <Link2 className="h-3.5 w-3.5" /> Attach master agreement
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {state && state.agreements.length > 0 && (
          <section className="rounded-2xl border border-border bg-card p-5 space-y-3">
            <h2 className="text-lg font-bold">Signed agreements</h2>
            <ul className="divide-y divide-border">
              {state.agreements.map((a) => (
                <li
                  key={a.agreementId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                >
                  <span className="min-w-0">
                    <span className="font-semibold">{a.title}</span>
                    <span className="block text-xs text-muted-foreground">
                      Signed by {a.signedName} on {new Date(a.signedAt).toLocaleString()} · version{" "}
                      {a.version}
                      {a.type === "master" && !a.isCurrent ? " · replaced" : ""} · {a.assetCount}{" "}
                      title(s)
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void download(a.agreementId)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted"
                  >
                    <Download className="h-3.5 w-3.5" /> PDF
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </ConsoleShell>
  );
}
