/** Browser helpers for producer agreements. */
export type AgreementSummary = {
  agreementId: string;
  type: "master" | "title_addendum";
  title: string;
  version: string;
  signedName: string;
  signedAt: string;
  textHash: string;
  isCurrent: boolean;
  titleName: string | null;
  assetCount: number;
};

export type AgreementsState = {
  kycApproved: boolean;
  kycMessage: string | null;
  currentVersion: string;
  masterSigned: boolean;
  master: AgreementSummary | null;
  needsNewVersion: boolean;
  preview: {
    title: string;
    version: string;
    intro: string;
    sections: { heading: string; body: string }[];
  } | null;
  signatureNames: string[];
  partyKind: "individual" | "company" | null;
  agreements: AgreementSummary[];
  titlesWithoutAgreement: { assetId: string; title: string; status: string }[];
};

async function readError(res: Response, fallback: string): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  const e = data.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return fallback;
}

export async function fetchAgreements(token: string): Promise<AgreementsState> {
  const res = await fetch("/api/public/v1/producer/agreements/", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(await readError(res, "Could not load your agreements."));
  return (await res.json()) as AgreementsState;
}

export async function postAgreementAction(
  token: string,
  body: Record<string, unknown>,
): Promise<{ agreement: AgreementSummary & { agreementId: string } }> {
  const res = await fetch("/api/public/v1/producer/agreements/", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res, "That didn't work. Please try again."));
  return (await res.json()) as { agreement: AgreementSummary & { agreementId: string } };
}

/** Downloads the signed agreement PDF (the request needs the bearer token). */
export async function downloadAgreementPdf(token: string, agreementId: string): Promise<void> {
  const res = await fetch(
    `/api/public/v1/producer/agreements/${encodeURIComponent(agreementId)}/pdf`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(await readError(res, "Could not download the agreement."));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `BQ-SQWAD-TV-agreement-${agreementId}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
