import { describe, expect, it } from "vitest";
import { isAdSuitableForViewer } from "@/lib/server/ads-policy";

describe("ad viewer suitability policy", () => {
  it("blocks adult-rated campaigns for viewers who are not adult eligible", () => {
    expect(
      isAdSuitableForViewer({ category: "entertainment", ageRating: "18+" }, false, "NG"),
    ).toBe(false);
    expect(
      isAdSuitableForViewer({ category: "entertainment", ageRating: "PG-13" }, false, "NG"),
    ).toBe(false);
    expect(isAdSuitableForViewer({ category: "entertainment", adultOnly: true }, false, "NG")).toBe(
      false,
    );
    expect(isAdSuitableForViewer({ category: "entertainment", ageRating: "18+" }, true, "NG")).toBe(
      true,
    );
  });

  it("shows unrated and all-ages ads to every viewer, signed in or not", () => {
    expect(isAdSuitableForViewer({ category: "entertainment" }, false, "NG")).toBe(true);
    expect(isAdSuitableForViewer({ category: "entertainment", ageRating: "G" }, false, "")).toBe(
      true,
    );
  });

  it("shows ads rated 18 only to viewers who are 18+ by their registration", () => {
    const campaign = { category: "entertainment", ageRating: "18" };
    expect(isAdSuitableForViewer(campaign, false, "NG")).toBe(false);
    expect(isAdSuitableForViewer(campaign, true, "NG")).toBe(true);
  });

  it("blocks restricted ad categories for every viewer", () => {
    expect(isAdSuitableForViewer({ category: "sports betting" }, true, "NG")).toBe(false);
    expect(isAdSuitableForViewer({ category: "alcohol" }, true, "NG")).toBe(false);
  });

  it("requires the viewer country to match a restricted campaign", () => {
    const campaign = { category: "entertainment", ageRating: "PG", territoryCodes: ["NG", "GH"] };
    expect(isAdSuitableForViewer(campaign, false, "NG")).toBe(true);
    expect(isAdSuitableForViewer(campaign, false, "US")).toBe(false);
    expect(isAdSuitableForViewer(campaign, false, "")).toBe(false);
  });

  it("fails closed when a campaign has no category", () => {
    expect(isAdSuitableForViewer({ title: "Uncategorized campaign" }, true, "NG")).toBe(false);
  });
});
