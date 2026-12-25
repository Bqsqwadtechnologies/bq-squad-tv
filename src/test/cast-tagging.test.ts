import { describe, expect, it } from "vitest";
import { castMembersSchema, isCastPhotoUrl, matchCast, normalizeCastMembers } from "@/lib/cast";

describe("cast tagging", () => {
  it("accepts real names, character names and BQ-hosted photos", () => {
    const parsed = castMembersSchema.parse([
      {
        actorName: " Funke Akindele ",
        characterName: "Jenifa",
        photoUrl: "https://tv.bqsqwad.com/api/public/v1/posters/abc_123.jpg",
      },
      { actorName: "Ramsey Nouah", characterName: "", photoUrl: "" },
    ]);
    expect(parsed[0]).toEqual({
      actorName: "Funke Akindele",
      characterName: "Jenifa",
      photoUrl: "https://tv.bqsqwad.com/api/public/v1/posters/abc_123.jpg",
    });
    expect(parsed[1]!.photoUrl).toBeNull();
  });

  it("rejects photos from other websites and blank names", () => {
    expect(isCastPhotoUrl("https://evil.example/pic.jpg")).toBe(false);
    expect(isCastPhotoUrl("javascript:alert(1)")).toBe(false);
    expect(() =>
      castMembersSchema.parse([{ actorName: "A", characterName: "", photoUrl: null }]),
    ).toThrow();
    expect(() =>
      castMembersSchema.parse([
        { actorName: "Valid Name", characterName: "", photoUrl: "https://x.com/a.jpg" },
      ]),
    ).toThrow();
  });

  it("reads older titles that stored plain names or name/role pairs", () => {
    expect(normalizeCastMembers({ cast: ["Osita Iheme", "Osita Iheme"] })).toEqual([
      { actorName: "Osita Iheme", characterName: "", photoUrl: null },
    ]);
    expect(normalizeCastMembers({ cast: [{ name: "Mercy Johnson", role: "Ada" }] })).toEqual([
      { actorName: "Mercy Johnson", characterName: "Ada", photoUrl: null },
    ]);
    expect(normalizeCastMembers({ cast: "Nkem Owoh, Patience Ozokwor" })).toHaveLength(2);
  });

  it("finds titles by actor real name or character name, ignoring case and accents", () => {
    const members = normalizeCastMembers({
      castMembers: [
        { actorName: "Genevieve Nnaji", characterName: "Adaeze", photoUrl: null },
        { actorName: "Pete Edochie", characterName: "Okonkwo", photoUrl: null },
      ],
    });
    expect(matchCast(members, "GENEVIEVE").map((m) => m.actorName)).toEqual(["Genevieve Nnaji"]);
    expect(matchCast(members, "okonkwo").map((m) => m.actorName)).toEqual(["Pete Edochie"]);
    expect(matchCast(members, "x")).toEqual([]);
  });
});
