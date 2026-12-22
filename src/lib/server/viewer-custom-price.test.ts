import { describe, expect, it } from "vitest";
import {
  applyViewerCustomPrice,
  customPriceIsFree,
  readViewerCustomPricing,
} from "./viewer-custom-price";

describe("viewer custom price", () => {
  it("applies a percentage of the normal price", () => {
    const p = readViewerCustomPricing({ mode: "percent", percent: 50 });
    expect(applyViewerCustomPrice(10, p, "NGN")).toBe(5);
    expect(customPriceIsFree(p, "NGN")).toBe(false);
    expect(customPriceIsFree(readViewerCustomPricing({ mode: "percent", percent: 0 }), "USD")).toBe(true);
  });
  it("applies a fixed rate only in its currency", () => {
    const p = readViewerCustomPricing({ mode: "fixed", currency: "ngn", ratePerMinuteMinor: 2.5 });
    expect(applyViewerCustomPrice(10, p, "NGN")).toBe(2.5);
    expect(applyViewerCustomPrice(10, p, "USD")).toBe(10);
  });
  it("ignores expired or invalid prices and keeps free titles free", () => {
    expect(readViewerCustomPricing({ mode: "percent", percent: 0, expiresAt: "2000-01-01T00:00:00Z" })).toBeNull();
    expect(readViewerCustomPricing({ mode: "percent", percent: -1 })).toBeNull();
    expect(readViewerCustomPricing("x")).toBeNull();
    const p = readViewerCustomPricing({ mode: "fixed", currency: "NGN", ratePerMinuteMinor: 3 });
    expect(applyViewerCustomPrice(0, p, "NGN")).toBe(0);
  });
});
