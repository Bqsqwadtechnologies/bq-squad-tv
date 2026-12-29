import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/firebase-admin", () => ({
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));

import {
  agreementPdf,
  allowedSignatureNames,
  assertSignatureMatches,
  hashAgreement,
  type AgreementRecord,
} from "@/lib/server/agreements";
import {
  buildMasterAgreement,
  buildMovieAddendum,
  type AgreementParty,
} from "@/lib/agreements/producer-agreement";

const person: AgreementParty = {
  kind: "individual",
  legalName: "Adaeze Okafor",
  registrationNumber: null,
  signatoryName: null,
  signatoryRole: null,
  dateOfBirth: "1990-04-02",
  idDescription: "NIN ending 4821",
  address: "12 Allen Avenue, Ikeja, Lagos, NG",
  country: "NG",
  email: "ada@example.com",
  phone: null,
  producerName: "Ada Films",
  producerAccountId: "prod_1",
};
const company: AgreementParty = {
  ...person,
  kind: "company",
  legalName: "Ada Films Ltd",
  registrationNumber: "RC123456",
  signatoryName: "Adaeze Okafor",
  signatoryRole: "Director",
  dateOfBirth: null,
  idDescription: null,
};
const terms = { defaultSharePercent: 50, minimumPayoutUsd: 500 };

describe("producer agreements", () => {
  it("fills the master agreement from verified details and current terms", () => {
    const doc = buildMasterAgreement(person, terms);
    const text = JSON.stringify(doc);
    expect(text).toContain("Adaeze Okafor");
    expect(text).toContain("50%");
    expect(text).toContain("500");
  });

  it("accepts only the verified name as the signature (case and spacing ignored)", () => {
    expect(() => assertSignatureMatches(person, "  adaeze   OKAFOR ")).not.toThrow();
    expect(() => assertSignatureMatches(person, "Someone Else")).toThrow(/verified legal name/);
    expect(allowedSignatureNames(company)).toEqual(["Adaeze Okafor", "Ada Films Ltd"]);
    expect(() => assertSignatureMatches(company, "Ada Films Ltd")).not.toThrow();
  });

  it("gives the same fingerprint for the same text and a different one when text changes", () => {
    const a = buildMasterAgreement(person, terms);
    expect(hashAgreement(a)).toBe(hashAgreement(buildMasterAgreement(person, terms)));
    expect(hashAgreement(a)).not.toBe(
      hashAgreement(buildMasterAgreement(person, { ...terms, defaultSharePercent: 60 })),
    );
  });

  it("produces a valid PDF with the signature record", () => {
    const document = buildMovieAddendum(
      company,
      {
        titleName: "Lagos Nights",
        rightsHolder: "Ada Films Ltd",
        territories: "",
        licencePeriod: "",
        specialTerms: "",
      },
      "agr_master",
    );
    const record = {
      agreementId: "agr_" + "a".repeat(32),
      type: "title_addendum",
      version: document.version,
      document,
      textHash: hashAgreement(document),
      signedName: "Adaeze Okafor",
      signedAt: "2026-12-29T10:00:00.000Z",
      signedFromIp: "1.2.3.4",
      signedUserAgent: "test",
      masterAgreementId: "agr_master",
    } as unknown as AgreementRecord;
    const bytes = agreementPdf(record);
    const head = Buffer.from(bytes.slice(0, 8)).toString("latin1");
    const tail = Buffer.from(bytes.slice(-8)).toString("latin1");
    expect(head.startsWith("%PDF-")).toBe(true);
    expect(tail).toContain("%%EOF");
    expect(Buffer.from(bytes).toString("latin1")).toContain("Electronic signature record");
  });
});
