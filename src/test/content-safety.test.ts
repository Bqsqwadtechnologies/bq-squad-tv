import { describe, expect, it } from "vitest";
import { decideContentSafety, isTitleRemoved } from "@/lib/server/content-safety";

const explicit = {
  status: "checked" as const,
  explicit: true,
  sampledFrames: 16,
  flaggedFrames: 5,
  maxScore: 0.9,
  labels: ["FEMALE_GENITALIA_EXPOSED"],
};

describe("content safety", () => {
  it("switches off explicit videos that are not rated 18+", () => {
    const decision = decideContentSafety({ ageRating: "PG" }, explicit);
    expect(decision.kind).toBe("quarantine");
  });
  it("keeps explicit videos rated 18+ for adults only", () => {
    expect(decideContentSafety({ ageRating: "18+" }, explicit).kind).toBe("allow_adult_only");
    expect(decideContentSafety({ adultOnly: true }, explicit).kind).toBe("allow_adult_only");
  });
  it("allows clean videos and failed checks", () => {
    expect(decideContentSafety({}, { ...explicit, explicit: false }).kind).toBe("allow");
    expect(decideContentSafety({}, { ...explicit, status: "unavailable" }).kind).toBe("allow");
    expect(decideContentSafety({}, undefined).kind).toBe("allow");
  });
  it("recognises deleted and blocked titles in any casing", () => {
    expect(isTitleRemoved({ status: "DELETED" })).toBe(true);
    expect(isTitleRemoved({ status: "BLOCKED" })).toBe(true);
    expect(isTitleRemoved({ contentStatus: "takedown" })).toBe(true);
    expect(isTitleRemoved({ status: "uploaded_pending_transcode" })).toBe(false);
  });
});
