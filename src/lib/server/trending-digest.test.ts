import { describe, expect, it } from "vitest";
import { digestMessage, pickDigestTitles } from "./trending-digest";
import { titleLiveMessage } from "./live-title-notifications";

const assets = Array.from({ length: 14 }, (_, i) => ({
  __id: `a${i}`,
  title: `Movie ${i}`,
  posterUrl: `https://cdn.example/${i}.jpg`,
  publishedAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
  score: i % 5,
}));

describe("trending digest", () => {
  it("picks the 10 highest-scoring movies", () => {
    const picked = pickDigestTitles(assets, "trending", (a) => Number(a["score"]));
    expect(picked).toHaveLength(10);
    expect(picked[0]!.title).toMatch(/Movie (4|9)/);
  });
  it("picks the 10 newest for the new-movies digest and skips adult titles", () => {
    const picked = pickDigestTitles([...assets, { __id: "x", title: "X", adultOnly: true, publishedAt: "2027-01-01" }], "new", () => 0);
    expect(picked[0]!.title).toBe("Movie 13");
    expect(picked.some((t) => t.id === "x")).toBe(false);
  });
  it("lists every title on its own line", () => {
    const msg = digestMessage("trending", pickDigestTitles(assets, "trending", () => 1));
    expect(msg.title).toBe("Top 10 trending movies right now");
    expect(msg.body.split("\n")).toHaveLength(10);
  });
});

describe("live notice", () => {
  it("says the movie is live and never mentions review", () => {
    const msg = titleLiveMessage("Lagos Nights");
    expect(msg.title).toBe("Lagos Nights is live");
    expect(msg.body).toBe("This movie is live. You can now watch this movie.");
    expect(JSON.stringify(msg)).not.toMatch(/review/i);
  });
});
