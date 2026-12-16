import { describe, expect, it } from "vitest";
import { firstUnmetPasswordRule, passwordMeetsRules } from "./password-rules";

describe("password rules", () => {
  it("accepts a password that meets every rule", () => {
    expect(passwordMeetsRules("Movie#Night9")).toBe(true);
    expect(firstUnmetPasswordRule("Movie#Night9")).toBeNull();
  });
  it("names the first rule that is not met", () => {
    expect(firstUnmetPasswordRule("Ab1!")).toMatch(/8 characters/);
    expect(firstUnmetPasswordRule("abcdefg1!")).toMatch(/capital/);
    expect(firstUnmetPasswordRule("ABCDEFG1!")).toMatch(/small/);
    expect(firstUnmetPasswordRule("Abcdefgh!")).toMatch(/number/);
    expect(firstUnmetPasswordRule("Abcdefgh1")).toMatch(/symbol/);
    expect(firstUnmetPasswordRule(" Abcdefg1!")).toMatch(/spaces/);
  });
});
