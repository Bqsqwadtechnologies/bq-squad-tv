import { describe, expect, it } from "vitest";
import { usernameBaseFromName, usernameCandidate } from "./system-username";

describe("system usernames", () => {
  it("builds a username from the person's name", () => {
    expect(usernameBaseFromName("Isaac Oshiomole", "abc123")).toBe("isaac-oshiomole");
    expect(usernameBaseFromName("  Ada  O'Neil!! ", "abc123")).toBe("ada-o-neil");
    expect(usernameBaseFromName("Zoé", "abc123")).toBe("zoe");
  });

  it("falls back when the name is too short or empty", () => {
    expect(usernameBaseFromName("A", "x9y8z7")).toBe("a-x9y8z7");
    expect(usernameBaseFromName("", "x9y8z7")).toBe("x9y8z7");
  });

  it("keeps usernames short and adds a number when taken", () => {
    expect(usernameBaseFromName("a".repeat(80), "f").length).toBeLessThanOrEqual(24);
    expect(usernameCandidate("isaac", 0)).toBe("isaac");
    expect(usernameCandidate("isaac", 1)).toBe("isaac-2");
  });
});
