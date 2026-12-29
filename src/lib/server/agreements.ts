import { createHash, randomUUID } from "node:crypto";
import { ApiError, type Firestore } from "@/lib/server/firebase-admin";
import { getKycProfile } from "@/lib/server/kyc/persistence";
import { getCountryRule } from "@/lib/kyc-country-rules";
import { getPricingConfig } from "@/lib/server/pricing";
import { getPlatformSettings } from "@/lib/server/platform-settings";
import { getPayoutRules } from "@/lib/server/payouts/rules";
import { requireZillionaireModule } from "@/lib/server/roles";
import { buildPdf, type PdfBlock } from "@/lib/server/simple-pdf";
import {
  MASTER_AGREEMENT_VERSION,
  agreementPlainText,
  buildMasterAgreement,
  buildMovieAddendum,
  normaliseSignatureName,
  type AddendumDetails,
  type AgreementDocument,
  type AgreementParty,
  type AgreementTerms,
} from "@/lib/agreements/producer-agreement";

export type AgreementType = "master" | "title_addendum";

export type AgreementRecord = {
  agreementId: string;
  uid: string;
  type: AgreementType;
  version: string;
  status: "signed";
  party: AgreementParty;
  document: AgreementDocument;
  textHash: string;
  signedName: string;
  signedAt: string;
  signedFromIp: string | null;
  signedUserAgent: string | null;
  masterAgreementId: string | null;
  assetIds: string[];
  addendum: AddendumDetails | null;
  createdAt: string;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function formatAddress(a: unknown): string | null {
  if (!a || typeof a !== "object") return null;
  const r = a as Record<string, unknown>;
  const parts = [r["line1"], r["line2"], r["city"], r["state"], r["postalCode"], r["country"]]
    .map(str)
    .filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

function idLabel(country: string, idTypeId: string | null): string | null {
  if (!idTypeId) return null;
  try {
    const rule = getCountryRule(country);
    return rule.acceptedPersonalIdTypes.find((t) => t.id === idTypeId)?.label ?? idTypeId;
  } catch {
    return idTypeId;
  }
}

/** Builds the agreement party from the producer's approved KYC only. */
export async function getAgreementParty(
  fs: Firestore,
  user: { uid: string; email: string | null },
): Promise<AgreementParty> {
  const profile = await getKycProfile(fs, user.uid, { decryptSensitive: true });
  if (!profile || profile.kycStatus !== "approved") {
    throw new ApiError(
      403,
      "KYC_NOT_APPROVED",
      profile?.kycStatus === "rejected"
        ? "Your identity check was not approved, so your agreement can't be created yet. Fix your verification first."
        : "Your agreement is created from your verified details, so your identity check must be approved first.",
    );
  }
  const producer = (await fs.getDoc(`producers/${user.uid}`).catch(() => null)) ?? {};
  const isCompany = profile.kycType === "producer_business";
  const country = str(profile.kycCountry) ?? "Unknown";
  const masked = str(profile.maskedIdNumber);
  const last4 = masked ? masked.replace(/[^0-9A-Za-z]/g, "").slice(-4) : null;
  const idType = idLabel(country, str(profile.idTypeId));
  const dob =
    str((profile as unknown as Record<string, unknown>)["decryptedDateOfBirth"]) ??
    str(profile.maskedDateOfBirth);
  const legalName = isCompany
    ? (str(profile.businessName) ?? str(profile.legalName))
    : str(profile.legalName);
  if (!legalName) {
    throw new ApiError(
      409,
      "KYC_NAME_MISSING",
      "Your verified legal name is missing from your identity check. Contact support to update it.",
    );
  }
  return {
    kind: isCompany ? "company" : "individual",
    legalName,
    registrationNumber: isCompany ? str(profile.companyRegNumber) : null,
    signatoryName: isCompany
      ? (str(profile.representative?.fullName) ?? str(profile.directorName))
      : null,
    signatoryRole: isCompany
      ? (str(profile.representative?.title) ?? (profile.directorName ? "Director" : null))
      : null,
    dateOfBirth: isCompany ? null : dob,
    idDescription: !isCompany && idType ? `${idType}${last4 ? ` ending ${last4}` : ""}` : null,
    address: formatAddress(isCompany ? profile.businessAddress : profile.residentialAddress),
    country,
    email: str(profile.officialEmail) ?? user.email,
    phone: str(profile.phone),
    producerName:
      str(producer["companyName"]) ??
      str(producer["displayName"]) ??
      str(producer["name"]) ??
      legalName,
    producerAccountId: str(producer["publicId"]) ?? user.uid,
  };
}

export async function resolveDefaultShareBps(fs: Firestore): Promise<number> {
  const pricing = await getPricingConfig(fs).catch(() => null);
  const configured = pricing?.defaultProducerShareBps;
  if (
    typeof configured === "number" &&
    Number.isInteger(configured) &&
    configured >= 0 &&
    configured <= 10_000
  ) {
    return configured;
  }
  return (await getPlatformSettings(fs)).defaultProducerShareBps;
}

export async function getAgreementTerms(fs: Firestore): Promise<AgreementTerms> {
  const [shareBps, rules] = await Promise.all([resolveDefaultShareBps(fs), getPayoutRules(fs)]);
  return {
    defaultSharePercent: shareBps / 100,
    minimumPayoutUsd: Math.round(rules.minimumPayoutUSDMinor) / 100,
  };
}

/** The names a producer may sign with: their verified legal name or company signatory. */
export function allowedSignatureNames(party: AgreementParty): string[] {
  const names =
    party.kind === "company" ? [party.signatoryName, party.legalName] : [party.legalName];
  return names.filter((n): n is string => Boolean(n));
}

export function assertSignatureMatches(party: AgreementParty, typedName: string) {
  const typed = normaliseSignatureName(typedName);
  const ok = allowedSignatureNames(party).some((n) => normaliseSignatureName(n) === typed);
  if (!ok) {
    const expected =
      party.kind === "company" && party.signatoryName
        ? `the authorised signatory's verified name (${party.signatoryName})`
        : `your verified legal name (${party.legalName})`;
    throw new ApiError(400, "SIGNATURE_NAME_MISMATCH", `Type ${expected} exactly to sign.`);
  }
}

export function hashAgreement(doc: AgreementDocument): string {
  return createHash("sha256").update(agreementPlainText(doc), "utf8").digest("hex");
}

export async function getCurrentMasterAgreement(
  fs: Firestore,
  uid: string,
): Promise<AgreementRecord | null> {
  const producer = await fs.getDoc(`producers/${uid}`).catch(() => null);
  const id = str(producer?.["masterAgreementId"]);
  if (!id) return null;
  const record = (await fs
    .getDoc(`producerAgreements/${id}`)
    .catch(() => null)) as AgreementRecord | null;
  if (!record || record.uid !== uid || record.type !== "master") return null;
  return record;
}

export function isCurrentMaster(record: AgreementRecord | null): boolean {
  return Boolean(record && record.version === MASTER_AGREEMENT_VERSION);
}

export async function listAgreements(fs: Firestore, uid: string): Promise<AgreementRecord[]> {
  const rows = (await fs
    .query("producerAgreements", {
      filters: [{ field: "uid", op: "EQUAL", value: uid }],
      limit: 200,
    })
    .catch(() => [])) as unknown as AgreementRecord[];
  return rows.sort((a, b) => String(b.signedAt).localeCompare(String(a.signedAt)));
}

function requestOrigin(request: Request) {
  return {
    ip:
      request.headers.get("cf-connecting-ip") ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      null,
    userAgent: (request.headers.get("user-agent") || "").slice(0, 400) || null,
  };
}

export async function signMasterAgreement(
  fs: Firestore,
  user: { uid: string; email: string | null },
  typedName: string,
  request: Request,
): Promise<AgreementRecord> {
  const party = await getAgreementParty(fs, user);
  assertSignatureMatches(party, typedName);
  const existing = await getCurrentMasterAgreement(fs, user.uid);
  if (existing && isCurrentMaster(existing)) return existing;
  const document = buildMasterAgreement(party, await getAgreementTerms(fs));
  const now = new Date().toISOString();
  const origin = requestOrigin(request);
  const record: AgreementRecord = {
    agreementId: `agr_${randomUUID().replace(/-/g, "")}`,
    uid: user.uid,
    type: "master",
    version: document.version,
    status: "signed",
    party,
    document,
    textHash: hashAgreement(document),
    signedName: typedName.trim(),
    signedAt: now,
    signedFromIp: origin.ip,
    signedUserAgent: origin.userAgent,
    masterAgreementId: null,
    assetIds: [],
    addendum: null,
    createdAt: now,
  };
  await fs.setDoc(
    `producerAgreements/${record.agreementId}`,
    record as unknown as Record<string, unknown>,
    {
      mustNotExist: true,
    },
  );
  await fs.patchDoc(`producers/${user.uid}`, {
    masterAgreementId: record.agreementId,
    masterAgreementVersion: record.version,
    masterAgreementSignedAt: now,
  });
  return record;
}

export async function signMovieAddendum(
  fs: Firestore,
  user: { uid: string; email: string | null },
  typedName: string,
  details: AddendumDetails,
  request: Request,
): Promise<AgreementRecord> {
  const master = await getCurrentMasterAgreement(fs, user.uid);
  if (!isCurrentMaster(master)) {
    throw new ApiError(
      409,
      "MASTER_AGREEMENT_REQUIRED",
      "Sign the current Master Licence Agreement before adding a movie agreement.",
    );
  }
  const party = await getAgreementParty(fs, user);
  assertSignatureMatches(party, typedName);
  const document = buildMovieAddendum(party, details, master!.agreementId);
  const now = new Date().toISOString();
  const origin = requestOrigin(request);
  const record: AgreementRecord = {
    agreementId: `agr_${randomUUID().replace(/-/g, "")}`,
    uid: user.uid,
    type: "title_addendum",
    version: document.version,
    status: "signed",
    party,
    document,
    textHash: hashAgreement(document),
    signedName: typedName.trim(),
    signedAt: now,
    signedFromIp: origin.ip,
    signedUserAgent: origin.userAgent,
    masterAgreementId: master!.agreementId,
    assetIds: [],
    addendum: details,
    createdAt: now,
  };
  await fs.setDoc(
    `producerAgreements/${record.agreementId}`,
    record as unknown as Record<string, unknown>,
    {
      mustNotExist: true,
    },
  );
  return record;
}

/** What is stored on a title so reviewers can see and open its agreement. */
export type TitleAgreementRef = {
  agreementId: string;
  type: AgreementType;
  version: string;
  signedAt: string;
  signedName: string;
  masterAgreementId: string;
  attachedAt: string;
};

/**
 * Checks the agreement a producer picked for a title. With no id, the current master
 * agreement is used. Throws when there is no signed current master agreement.
 */
export async function resolveTitleAgreement(
  fs: Firestore,
  uid: string,
  agreementId: string | null | undefined,
): Promise<{ ref: TitleAgreementRef; record: AgreementRecord }> {
  const master = await getCurrentMasterAgreement(fs, uid);
  if (!isCurrentMaster(master)) {
    throw new ApiError(
      409,
      "MASTER_AGREEMENT_REQUIRED",
      "Sign the current Master Licence Agreement under Producer → Agreements before submitting a title.",
    );
  }
  let record: AgreementRecord = master!;
  if (agreementId && agreementId !== master!.agreementId) {
    const doc = (await fs
      .getDoc(`producerAgreements/${agreementId}`)
      .catch(() => null)) as AgreementRecord | null;
    if (!doc || doc.uid !== uid || doc.status !== "signed" || doc.type !== "title_addendum") {
      throw new ApiError(400, "AGREEMENT_INVALID", "The chosen movie agreement was not found.");
    }
    record = doc;
  }
  return {
    record,
    ref: {
      agreementId: record.agreementId,
      type: record.type,
      version: record.version,
      signedAt: record.signedAt,
      signedName: record.signedName,
      masterAgreementId: master!.agreementId,
      attachedAt: new Date().toISOString(),
    },
  };
}

export async function linkAgreementToAsset(
  fs: Firestore,
  record: AgreementRecord,
  assetId: string,
): Promise<void> {
  const ids = Array.isArray(record.assetIds) ? record.assetIds : [];
  if (ids.includes(assetId)) return;
  await fs
    .patchDoc(`producerAgreements/${record.agreementId}`, {
      assetIds: [...ids, assetId].slice(-500),
    })
    .catch(() => undefined);
}

export function agreementPdf(record: AgreementRecord): Uint8Array {
  const doc = record.document;
  const blocks: PdfBlock[] = [
    { kind: "title", text: doc.title },
    { kind: "small", text: `Version ${doc.version}  |  Agreement ID ${record.agreementId}` },
    { kind: "space" },
    ...doc.intro.split("\n\n").map((p) => ({ kind: "paragraph" as const, text: p })),
    ...doc.sections.flatMap((s) => [
      { kind: "heading" as const, text: s.heading },
      { kind: "paragraph" as const, text: s.body },
    ]),
    { kind: "space" },
    { kind: "heading", text: "Electronic signature record" },
    {
      kind: "paragraph",
      text:
        `Signed by: ${record.signedName}\n` +
        `Signed at (UTC): ${record.signedAt}\n` +
        `IP address: ${record.signedFromIp ?? "not recorded"}\n` +
        `Device: ${record.signedUserAgent ?? "not recorded"}\n` +
        (record.masterAgreementId ? `Master agreement: ${record.masterAgreementId}\n` : "") +
        `Text fingerprint (SHA-256): ${record.textHash}`,
    },
  ];
  return buildPdf(blocks, `BQ SQWAD TV  |  ${record.agreementId}`);
}

/** Zillionaire reviewers (content or moderation module) may open any producer's agreement. */
export async function canReviewAgreements(
  fs: Firestore,
  user: Parameters<typeof requireZillionaireModule>[1],
): Promise<boolean> {
  for (const mod of ["content", "moderation"] as const) {
    try {
      await requireZillionaireModule(fs, user, mod);
      return true;
    } catch {
      // try the next module
    }
  }
  return false;
}

export { MASTER_AGREEMENT_VERSION };
