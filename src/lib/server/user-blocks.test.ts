import { describe, expect, it } from "vitest";
import { blockIdFor, withoutBlocked } from "@/lib/server/user-blocks";

describe("user blocks", () => {
  it("hides only items written by blocked accounts", () => {
    const items = [
      { id: "1", authorUid: "a" },
      { id: "2", authorUid: "b" },
      { id: "3", authorUid: null },
    ];
    const visible = withoutBlocked(items, new Set(["b"]), (i) => i.authorUid);
    expect(visible.map((i) => i.id)).toEqual(["1", "3"]);
  });
  it("returns the same list when nothing is blocked", () => {
    const items = [{ authorUid: "a" }];
    expect(withoutBlocked(items, new Set(), (i) => i.authorUid)).toBe(items);
  });
  it("gives each account a stable opaque block id that does not reveal the account id", async () => {
    const first = await blockIdFor("user-123");
    expect(first).toMatch(/^[a-f0-9]{32}$/);
    expect(await blockIdFor("user-123")).toBe(first);
    expect(first).not.toContain("user-123");
    expect(await blockIdFor("user-456")).not.toBe(first);
  });
});
