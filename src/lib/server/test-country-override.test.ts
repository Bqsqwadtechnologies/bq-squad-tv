import { describe, expect, it } from "vitest";
import { testCountryProfileFields } from "./residency";

describe("owner test country", () => {
  it("keeps the real country aside when a test country is set", () => {
    const fields = testCountryProfileFields({ countryCode: "NG" }, "GB");
    expect(fields).toMatchObject({
      countryTestOverride: "GB",
      countryCode: "GB",
      countryCodeBeforeOverride: "NG",
      preferredCurrency: "GBP",
    });
  });

  it("does not lose the real country when switching between test countries", () => {
    const fields = testCountryProfileFields(
      { countryCode: "GB", countryTestOverride: "GB", countryCodeBeforeOverride: "NG" },
      "GH",
    );
    expect(fields["countryCodeBeforeOverride"]).toBe("NG");
  });

  it("puts the real country back on AUTO instead of staying in the test country", () => {
    const fields = testCountryProfileFields(
      { countryCode: "GB", countryTestOverride: "GB", countryCodeBeforeOverride: "NG" },
      null,
    );
    expect(fields).toMatchObject({
      countryTestOverride: null,
      countryCode: "NG",
      preferredCurrency: "NGN",
    });
  });

  it("prefers the confirmed IP residency country on AUTO", () => {
    const fields = testCountryProfileFields(
      {
        countryCode: "GB",
        countryTestOverride: "GB",
        countryCodeBeforeOverride: "NG",
        countryResidency: { confirmedCountry: "KE", confirmedAt: "2026-12-01T00:00:00.000Z" },
      },
      null,
    );
    expect(fields["countryCode"]).toBe("KE");
  });

  it("leaves accounts without a test country untouched on AUTO", () => {
    expect(testCountryProfileFields({ countryCode: "NG" }, null)).toEqual({
      countryTestOverride: null,
    });
  });
});
