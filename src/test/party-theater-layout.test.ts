import { describe, expect, it } from "vitest";
import { arrangeSides, moveUp } from "@/lib/party-theater-layout";

describe("party fullscreen tiles", () => {
  it("fills one side, then the other, without moving anyone already shown", () => {
    expect(arrangeSides(["a"])).toEqual({ left: [], right: ["a"] });
    expect(arrangeSides(["a", "b"])).toEqual({ left: [], right: ["a", "b"] });
    expect(arrangeSides(["a", "b", "c"])).toEqual({ left: ["c"], right: ["a", "b"] });
    expect(arrangeSides(["a", "b", "c", "d"])).toEqual({ left: ["c", "d"], right: ["a", "b"] });
    expect(arrangeSides(["a", "b", "c", "d", "e", "f"])).toEqual({
      left: ["c", "d", "f"],
      right: ["a", "b", "e"],
    });
  });
  it("lets a viewer move people to the other side and up", () => {
    expect(arrangeSides(["a", "b", "c"], { a: "left" })).toEqual({
      left: ["a", "c"],
      right: ["b"],
    });
    const order = moveUp([], ["a", "b"], "b");
    expect(arrangeSides(["a", "b"], {}, order)).toEqual({ left: [], right: ["b", "a"] });
  });
});
