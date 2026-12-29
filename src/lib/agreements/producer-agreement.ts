/**
 * Producer agreement wording (Master Licence Agreement and Movie Licence Addendum).
 *
 * DRAFT WORDING: must be reviewed by a lawyer before it is relied on. Changing any text
 * here requires a new AGREEMENT_VERSION so producers are asked to accept it again.
 */

export const MASTER_AGREEMENT_VERSION = "2026-12-29-draft-1";
export const ADDENDUM_VERSION = "2026-12-29-draft-1";

export type AgreementParty = {
  kind: "individual" | "company";
  /** Individual: legal name on the ID. Company: registered company name. */
  legalName: string;
  /** Company only: registration number. */
  registrationNumber: string | null;
  /** Company only: authorised signatory and role. */
  signatoryName: string | null;
  signatoryRole: string | null;
  /** Individual only: date of birth (YYYY-MM-DD) when available. */
  dateOfBirth: string | null;
  idDescription: string | null;
  address: string | null;
  country: string;
  email: string | null;
  phone: string | null;
  producerName: string;
  producerAccountId: string;
};

export type AgreementSection = { heading: string; body: string };

export type AgreementDocument = {
  title: string;
  version: string;
  intro: string;
  sections: AgreementSection[];
};

export type AgreementTerms = {
  defaultSharePercent: number;
  minimumPayoutUsd: number;
};

export type AddendumDetails = {
  titleName: string;
  rightsHolder: string;
  territories: string;
  licencePeriod: string;
  specialTerms: string;
};

export function describeParty(party: AgreementParty): string {
  const lines: string[] = [];
  if (party.kind === "company") {
    lines.push(`Company: ${party.legalName}`);
    if (party.registrationNumber) lines.push(`Registration number: ${party.registrationNumber}`);
    lines.push(`Country of registration: ${party.country}`);
    if (party.address) lines.push(`Registered address: ${party.address}`);
    if (party.signatoryName) {
      lines.push(
        `Authorised signatory: ${party.signatoryName}${party.signatoryRole ? ` (${party.signatoryRole})` : ""}`,
      );
    }
  } else {
    lines.push(`Full legal name: ${party.legalName}`);
    if (party.dateOfBirth) lines.push(`Date of birth: ${party.dateOfBirth}`);
    lines.push(`Country: ${party.country}`);
    if (party.address) lines.push(`Address: ${party.address}`);
    if (party.idDescription) lines.push(`Identity document: ${party.idDescription}`);
  }
  if (party.email) lines.push(`Email: ${party.email}`);
  if (party.phone) lines.push(`Phone: ${party.phone}`);
  lines.push(`Producer name: ${party.producerName}`);
  lines.push(`Producer account ID: ${party.producerAccountId}`);
  return lines.join("\n");
}

export function buildMasterAgreement(
  party: AgreementParty,
  terms: AgreementTerms,
): AgreementDocument {
  const who = party.kind === "company" ? party.legalName : party.legalName;
  return {
    title: "BQ SQWAD TV Producer Master Licence Agreement",
    version: MASTER_AGREEMENT_VERSION,
    intro:
      `This agreement is between BQ SQWAD Technologies ("BQ SQWAD TV", "we") and ${who} ` +
      `("the Producer", "you"). It covers every title you upload to BQ SQWAD TV now or in the future, ` +
      `unless a Movie Licence Addendum for a title says otherwise.\n\nProducer details (from verified KYC):\n` +
      describeParty(party),
    sections: [
      {
        heading: "1. Licence you give us",
        body:
          "You give BQ SQWAD TV a non-exclusive, worldwide licence (limited to the countries you choose for each title) " +
          "to store, encode, stream and show your uploaded titles to viewers on our website, apps and TV apps, and to use " +
          "the title name, posters, artwork and trailer to promote the title and BQ SQWAD TV. You keep ownership of your content.",
      },
      {
        heading: "2. Your promise about rights",
        body:
          "You confirm that you own, or have written permission to license, every title you upload, including its music, " +
          "footage, images and the people who appear in it, and that it does not break any law or anyone else's rights. " +
          "You will cover our losses if a claim is made because this promise was not true.",
      },
      {
        heading: "3. Prices and revenue share",
        body:
          "BQ SQWAD TV sets the price viewers pay. You earn a share of every paid minute watched, from the first paid minute, " +
          `with no minimum number of views. The standard producer share is ${terms.defaultSharePercent}%. BQ SQWAD TV may set a ` +
          "different share for a title. You will be notified whenever it changes, and a change only affects earnings after it. " +
          "Earnings already recorded are never reduced.",
      },
      {
        heading: "4. Payouts",
        body:
          `You can withdraw once your available balance reaches US$${terms.minimumPayoutUsd} (shown in your local currency at the ` +
          "current rate). Payouts go to the verified bank account on your producer account. We may hold a payout while we " +
          "check fraud, chargebacks or a rights claim.",
      },
      {
        heading: "5. Review and removal",
        body:
          "Every title is reviewed before it goes live. We may decline a title, ask for changes, or remove a live title " +
          "if we receive a credible rights claim, a legal request, or the title breaks our content rules. You may ask us to " +
          "take a title down at any time; it will be removed within 7 days.",
      },
      {
        heading: "6. How this agreement ends",
        body:
          "Either side can end this agreement with 30 days' written notice. Titles are then removed from new viewing, " +
          "earnings already made are still paid, and the promotion licence ends once the titles are removed.",
      },
      {
        heading: "7. Changes to this agreement",
        body:
          "If we change this agreement we will show you the new version and ask you to accept it before your next upload. " +
          "Your earlier signed versions stay available to download.",
      },
      {
        heading: "8. Electronic signature",
        body:
          "By ticking the box, typing your full legal name and pressing Accept & Sign, you sign this agreement electronically. " +
          "We keep a record of the version, the time, your IP address and device, and a fingerprint of this exact text.",
      },
    ],
  };
}

export function buildMovieAddendum(
  party: AgreementParty,
  details: AddendumDetails,
  masterAgreementId: string,
): AgreementDocument {
  return {
    title: `Movie Licence Addendum - ${details.titleName}`,
    version: ADDENDUM_VERSION,
    intro:
      `This addendum adds terms for one title to the Producer Master Licence Agreement (${masterAgreementId}) ` +
      `between BQ SQWAD Technologies and ${party.legalName}. Where this addendum and the master agreement differ, ` +
      `this addendum applies to this title only.\n\nProducer details (from verified KYC):\n` +
      describeParty(party),
    sections: [
      { heading: "1. Title", body: details.titleName },
      { heading: "2. Rights holder", body: details.rightsHolder },
      { heading: "3. Territories", body: details.territories || "As chosen on the upload page." },
      {
        heading: "4. Licence period",
        body: details.licencePeriod || "Until either side ends it under the master agreement.",
      },
      { heading: "5. Special terms", body: details.specialTerms || "None." },
    ],
  };
}

/** The exact text that is signed and fingerprinted. */
export function agreementPlainText(doc: AgreementDocument): string {
  return [
    doc.title,
    `Version ${doc.version}`,
    "",
    doc.intro,
    "",
    ...doc.sections.flatMap((s) => [s.heading, s.body, ""]),
  ].join("\n");
}

/** Signature must match the verified name (spacing and letter case ignored). */
export function normaliseSignatureName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
