import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Download, FileSignature } from "lucide-react";
import { AgreementSignBox } from "@/components/producer/AgreementSignBox";
import {
  downloadAgreementPdf,
  fetchAgreements,
  postAgreementAction,
  type AgreementsState,
} from "@/lib/agreements/client";

export type AgreementChoice = { ready: boolean; agreementId: string | null };

/**
 * Upload step: the producer uses their master agreement, signs a new agreement for this
 * movie, or reads the agreement first.
 */
export function AgreementPicker({
  token,
  titleName,
  onChange,
}: {
  token: string;
  titleName: string;
  onChange: (choice: AgreementChoice) => void;
}) {
  const [state, setState] = useState<AgreementsState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<"master" | "addendum">("master");
  const [showText, setShowText] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addendumId, setAddendumId] = useState<string | null>(null);
  const [rightsHolder, setRightsHolder] = useState("");
  const [territories, setTerritories] = useState("");
  const [licencePeriod, setLicencePeriod] = useState("");
  const [specialTerms, setSpecialTerms] = useState("");

  async function load() {
    try {
      setLoadError(null);
      setState(await fetchAgreements(token));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load your agreement.");
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (!state?.masterSigned) onChange({ ready: false, agreementId: null });
    else if (mode === "master") onChange({ ready: true, agreementId: null });
    else onChange({ ready: Boolean(addendumId), agreementId: addendumId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.masterSigned, mode, addendumId]);

  async function signMaster(typedName: string) {
    setBusy(true);
    setError(null);
    try {
      const { agreement } = await postAgreementAction(token, {
        action: "sign_master",
        typedName,
        accept: true,
      });
      await downloadAgreementPdf(token, agreement.agreementId).catch(() => undefined);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Signing failed.");
    } finally {
      setBusy(false);
    }
  }

  async function signAddendum(typedName: string) {
    setBusy(true);
    setError(null);
    try {
      const { agreement } = await postAgreementAction(token, {
        action: "sign_addendum",
        typedName,
        accept: true,
        titleName: titleName.trim() || "Untitled",
        rightsHolder,
        territories,
        licencePeriod,
        specialTerms,
      });
      setAddendumId(agreement.agreementId);
      await downloadAgreementPdf(token, agreement.agreementId).catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Signing failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sm:col-span-2 rounded-xl border border-primary/40 bg-primary/5 p-4 space-y-3">
      <p className="flex items-center gap-1.5 text-sm font-semibold">
        <FileSignature className="h-4 w-4 text-primary" /> Agreement (required)
      </p>
      {loadError && (
        <p className="text-xs text-red-600">
          {loadError}{" "}
          <button type="button" className="underline" onClick={() => void load()}>
            Try again
          </button>
        </p>
      )}
      {!state && !loadError && <p className="text-xs text-muted-foreground">Loading…</p>}
      {state && !state.kycApproved && (
        <p className="text-xs text-amber-700">
          {state.kycMessage}{" "}
          <Link to="/producer" hash="verification" className="underline">
            Go to verification
          </Link>
        </p>
      )}
      {state?.kycApproved && !state.masterSigned && (
        <>
          <p className="text-xs text-muted-foreground">
            {state.needsNewVersion
              ? "The Master Licence Agreement has a new version. Sign it to keep submitting titles."
              : "Sign your Master Licence Agreement once. It covers every movie you upload. It was filled in from your verified details."}
          </p>
          <button
            type="button"
            className="text-xs font-semibold text-primary underline"
            onClick={() => setShowText((v) => !v)}
          >
            {showText ? "Hide agreement" : "Read the agreement"}
          </button>
          {showText && state.preview && <AgreementText doc={state.preview} />}
          <AgreementSignBox
            expectedNames={state.signatureNames}
            busy={busy}
            label="Accept and sign"
            onSign={(n) => void signMaster(n)}
          />
        </>
      )}
      {state?.masterSigned && (
        <>
          <div className="flex flex-wrap gap-2 text-xs">
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={mode === "master"} onChange={() => setMode("master")} />
              Use my Master Licence Agreement
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={mode === "addendum"}
                onChange={() => setMode("addendum")}
              />
              Add a new agreement for this movie
            </label>
          </div>
          {state.master && (
            <p className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
              Master agreement signed by {state.master.signedName} on{" "}
              {new Date(state.master.signedAt).toLocaleDateString()}.
              <button
                type="button"
                className="inline-flex items-center gap-1 underline"
                onClick={() =>
                  void downloadAgreementPdf(token, state.master!.agreementId).catch((e) =>
                    setError(e instanceof Error ? e.message : "Download failed."),
                  )
                }
              >
                <Download className="h-3 w-3" /> Download
              </button>
              <Link to="/producer/agreements" className="underline">
                Read it
              </Link>
            </p>
          )}
          {mode === "addendum" &&
            (addendumId ? (
              <p className="flex items-center gap-1.5 text-xs text-emerald-700">
                <CheckCircle2 className="h-4 w-4" /> Movie agreement signed and attached to this
                title.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Rights holder" value={rightsHolder} onChange={setRightsHolder} />
                <Field
                  label="Territories (blank = worldwide)"
                  value={territories}
                  onChange={setTerritories}
                />
                <Field
                  label="Licence period (blank = until removed)"
                  value={licencePeriod}
                  onChange={setLicencePeriod}
                />
                <Field
                  label="Special terms for this movie (optional)"
                  value={specialTerms}
                  onChange={setSpecialTerms}
                />
                <div className="sm:col-span-2">
                  <AgreementSignBox
                    expectedNames={state.signatureNames}
                    busy={busy || rightsHolder.trim().length < 2}
                    label="Sign movie agreement"
                    onSign={(n) => void signAddendum(n)}
                  />
                </div>
              </div>
            ))}
        </>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div>
      <label className="text-xs font-medium">{label}</label>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
      />
    </div>
  );
}

export function AgreementText({
  doc,
}: {
  doc: {
    title: string;
    version: string;
    intro: string;
    sections: { heading: string; body: string }[];
  };
}) {
  return (
    <div className="max-h-96 overflow-y-auto rounded-lg border border-border bg-background p-4 text-xs leading-relaxed">
      <p className="text-sm font-bold">{doc.title}</p>
      <p className="mb-2 text-[11px] text-muted-foreground">Version {doc.version}</p>
      {doc.intro.split("\n\n").map((p, i) => (
        <p key={i} className="mb-2 whitespace-pre-line">
          {p}
        </p>
      ))}
      {doc.sections.map((s) => (
        <div key={s.heading} className="mb-2">
          <p className="font-semibold">{s.heading}</p>
          <p className="whitespace-pre-line">{s.body}</p>
        </div>
      ))}
    </div>
  );
}
