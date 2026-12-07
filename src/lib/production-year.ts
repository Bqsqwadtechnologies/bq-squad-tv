import { z } from "zod";

/** Earliest year a film can have been made. */
export const EARLIEST_PRODUCTION_YEAR = 1888;
/** How many years ahead of today a title may be dated (in production or upcoming). */
export const PRODUCTION_YEAR_LOOKAHEAD = 5;

export function latestProductionYear(now: Date = new Date()): number {
  return now.getFullYear() + PRODUCTION_YEAR_LOOKAHEAD;
}

/** Turns 2026, "2026" or " 2026 " into 2026; blank values become `fallback`. */
export function normalizeProductionYear(value: unknown, fallback: number | undefined): unknown {
  if (value === "" || value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? fallback : Number(trimmed);
  }
  return value;
}

export function isValidProductionYear(value: unknown, now: Date = new Date()): boolean {
  const year = normalizeProductionYear(value, undefined);
  return (
    typeof year === "number" &&
    Number.isInteger(year) &&
    year >= EARLIEST_PRODUCTION_YEAR &&
    year <= latestProductionYear(now)
  );
}

const yearNumber = () =>
  z
    .number({ invalid_type_error: "Production year must be a four-digit year." })
    .int("Production year must be a four-digit year.")
    .min(
      EARLIEST_PRODUCTION_YEAR,
      `Production year can't be earlier than ${EARLIEST_PRODUCTION_YEAR}.`,
    )
    .refine((year) => year <= latestProductionYear(), {
      message: `Production year can be at most ${PRODUCTION_YEAR_LOOKAHEAD} years from now.`,
    });

/** Required year that accepts numbers or numeric strings; blank defaults to the current year. */
export const productionYearSchema = () =>
  z.preprocess((value) => normalizeProductionYear(value, new Date().getFullYear()), yearNumber());

/** Optional year that accepts numbers or numeric strings; blank stays unset. */
export const optionalProductionYearSchema = () =>
  z.preprocess((value) => normalizeProductionYear(value, undefined), yearNumber().optional());
