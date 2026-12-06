import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  isValidProductionYear,
  latestProductionYear,
  optionalProductionYearSchema,
  productionYearSchema,
} from "@/lib/production-year";

const thisYear = new Date().getFullYear();

describe("production year", () => {
  it("accepts numbers and numeric strings, including future titles", () => {
    const schema = z.object({ productionYear: productionYearSchema() });
    expect(schema.parse({ productionYear: "2026" }).productionYear).toBe(2026);
    expect(schema.parse({ productionYear: 2026 }).productionYear).toBe(2026);
    expect(schema.parse({ productionYear: " 1972 " }).productionYear).toBe(1972);
    expect(schema.parse({ productionYear: thisYear + 5 }).productionYear).toBe(thisYear + 5);
  });

  it("defaults a blank year to this year", () => {
    const schema = z.object({ productionYear: productionYearSchema() });
    expect(schema.parse({}).productionYear).toBe(thisYear);
    expect(schema.parse({ productionYear: "" }).productionYear).toBe(thisYear);
    expect(schema.parse({ productionYear: null }).productionYear).toBe(thisYear);
  });

  it("keeps optional years unset when blank", () => {
    const schema = z.object({ productionYear: optionalProductionYearSchema() });
    expect(schema.parse({}).productionYear).toBeUndefined();
    expect(schema.parse({ productionYear: "" }).productionYear).toBeUndefined();
    expect(schema.parse({ productionYear: "2027" }).productionYear).toBe(2027);
  });

  it("rejects impossible years with a clear message", () => {
    const schema = z.object({ productionYear: productionYearSchema() });
    expect(schema.safeParse({ productionYear: 1700 }).success).toBe(false);
    expect(schema.safeParse({ productionYear: thisYear + 6 }).success).toBe(false);
    expect(schema.safeParse({ productionYear: "20x6" }).success).toBe(false);
    expect(isValidProductionYear("2026")).toBe(true);
    expect(isValidProductionYear(latestProductionYear() + 1)).toBe(false);
  });
});
