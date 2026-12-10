import { describe, expect, it } from "vitest";
import { explainCorsFailure } from "@/routes/api/public/v1/zillionaire/storage/b2-cors";

describe("Backblaze CORS failure explanations", () => {
  it("explains missing bucket-settings permission", () => {
    expect(
      explainCorsFailure({ ok: false, step: "write_failed", status: 403, detail: "AccessDenied" }),
    ).toMatch(/writeBuckets/);
  });
  it("explains a rejected key", () => {
    expect(
      explainCorsFailure({
        ok: false,
        step: "write_failed",
        status: 400,
        detail: "InvalidAccessKeyId",
      }),
    ).toMatch(/rejected the key/);
  });
  it("explains a rule that did not apply", () => {
    expect(
      explainCorsFailure({
        ok: false,
        step: "write_failed",
        status: 200,
        detail: "rule_not_applied",
      }),
    ).toMatch(/did not show up/);
  });
  it("explains network errors", () => {
    expect(explainCorsFailure({ ok: false, step: "error" })).toMatch(/could not be reached/);
  });
});
