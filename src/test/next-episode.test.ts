import { describe, expect, it } from "vitest";
import { pickNextEpisode } from "@/lib/server/next-episode";

const live = (title: string, extra: Record<string, unknown> = {}) => ({
  status: "ready",
  contentStatus: "published",
  title,
  ...extra,
});

describe("pickNextEpisode", () => {
  const rows = [
    { id: "e2", season: 1, episode: 2, doc: live("Two") },
    { id: "e1", season: 1, episode: 1, doc: live("One") },
    { id: "s2e1", season: 2, episode: 1, doc: live("S2 One") },
  ];
  it("plays the next episode in order", () => {
    expect(pickNextEpisode("e1", rows, "NG")?.id).toBe("e2");
    expect(pickNextEpisode("e2", rows, "NG")?.id).toBe("s2e1");
    expect(pickNextEpisode("s2e1", rows, "NG")).toBeNull();
  });
  it("skips episodes that are not approved yet", () => {
    const pending = [
      rows[1]!,
      { id: "e2", season: 1, episode: 2, doc: live("Two", { contentStatus: "pending_review" }) },
      rows[2]!,
    ];
    expect(pickNextEpisode("e1", pending, "NG")?.id).toBe("s2e1");
  });
  it("skips episodes not available in the viewer's country", () => {
    const limited = [
      rows[1]!,
      {
        id: "e2",
        season: 1,
        episode: 2,
        doc: live("Two", { regionAvailability: { mode: "WHITELIST", countries: ["GH"] } }),
      },
    ];
    expect(pickNextEpisode("e1", limited, "NG")).toBeNull();
    expect(pickNextEpisode("e1", limited, "GH")?.id).toBe("e2");
  });
});
