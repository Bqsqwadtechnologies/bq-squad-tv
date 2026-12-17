import { describe, expect, it } from "vitest";
import { hashHandoffCode, newHandoffCode, safeHandoffPath } from "./web-handoff";

describe("app-to-website hand-off", () => {
  it("only continues to console and account pages on this site", () => {
    expect(safeHandoffPath("/producer")).toBe("/producer");
    expect(safeHandoffPath("/producer/upload?x=1")).toBe("/producer/upload?x=1");
    expect(safeHandoffPath("/provider")).toBe("/provider");
    expect(safeHandoffPath("/zillionaire/live-tv")).toBe("/zillionaire/live-tv");
    expect(safeHandoffPath("//evil.example/producer")).toBe("/");
    expect(safeHandoffPath("https://evil.example")).toBe("/");
    expect(safeHandoffPath("/producers-fake")).toBe("/");
    expect(safeHandoffPath("/\\evil.example")).toBe("/");
    expect(safeHandoffPath(undefined)).toBe("/");
  });

  it("makes long random codes and stores only a hash", async () => {
    const a = newHandoffCode();
    const b = newHandoffCode();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    const hash = await hashHandoffCode(a);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(a);
  });
});
