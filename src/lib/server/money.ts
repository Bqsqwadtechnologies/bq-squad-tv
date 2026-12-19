import { ApiError } from "./firebase-admin";

const SECONDS_PER_MINUTE = 60n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** Per-minute rates may carry up to eight decimals of a minor unit. */
const RATE_SCALE = 100_000_000n;

function requireRateMicros(value: number, name: string): bigint {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER / 100_000_000) {
    throw new ApiError(400, "INVALID_MONEY_INPUT", `${name} must be a non-negative rate.`);
  }
  return BigInt(Math.round(value * 100_000_000));
}

function requireNonNegativeSafeInteger(value: number, name: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(400, "INVALID_MONEY_INPUT", `${name} must be a non-negative safe integer.`);
  }
  return BigInt(value);
}

/**
 * Returns the exact cumulative charge in the currency's minor units, rounded
 * half-up once for the cumulative session total. Because the
 * cumulative seconds are used, heartbeat boundaries cannot introduce rounding
 * drift: incremental debits are differences between two cumulative totals.
 */
export function cumulativeCostKobo(ratePerMinuteKobo: number, billableSeconds: number): number {
  const rateMicros = requireRateMicros(ratePerMinuteKobo, "ratePerMinuteKobo");
  const seconds = requireNonNegativeSafeInteger(billableSeconds, "billableSeconds");
  const numerator = rateMicros * seconds;
  const divisor = SECONDS_PER_MINUTE * RATE_SCALE;
  const rounded = (numerator + divisor / 2n) / divisor;
  if (rounded > MAX_SAFE) {
    throw new ApiError(
      400,
      "MONEY_LIMIT_EXCEEDED",
      "The calculated session amount exceeds the supported range.",
    );
  }
  return Number(rounded);
}

/** Exact incremental debit between cumulative session checkpoints. */
export function incrementalCostKobo(
  ratePerMinuteKobo: number,
  previousBillableSeconds: number,
  nextBillableSeconds: number,
): number {
  if (
    !Number.isSafeInteger(previousBillableSeconds) ||
    previousBillableSeconds < 0 ||
    !Number.isSafeInteger(nextBillableSeconds) ||
    nextBillableSeconds < previousBillableSeconds
  ) {
    throw new ApiError(
      400,
      "INVALID_MONEY_INPUT",
      "Cumulative billable seconds must be non-negative and monotonic.",
    );
  }
  return (
    cumulativeCostKobo(ratePerMinuteKobo, nextBillableSeconds) -
    cumulativeCostKobo(ratePerMinuteKobo, previousBillableSeconds)
  );
}

/**
 * Calculates micro-minor-units as an exact integer quotient plus a remainder over 60.
 * Persist both values if a workflow needs sub-minor-unit accrual between settlements.
 */
export function accrueMicroKobo(
  ratePerMinuteKobo: number,
  billableSeconds: number,
): { microKobo: string; remainderOver60: string } {
  const rateMicros = requireRateMicros(ratePerMinuteKobo, "ratePerMinuteKobo");
  const seconds = requireNonNegativeSafeInteger(billableSeconds, "billableSeconds");
  // Rates are held at 1e-8 of a minor unit; accrual is reported in micro (1e-6) units.
  const numerator = (rateMicros * seconds) / (RATE_SCALE / 1_000_000n);
  return {
    microKobo: (numerator / SECONDS_PER_MINUTE).toString(),
    remainderOver60: (numerator % SECONDS_PER_MINUTE).toString(),
  };
}

/** Converts an exact non-negative micro-minor-unit integer to minor units using half-up rounding. */
export function settleMicroKoboToKobo(microKobo: string): number {
  if (!/^(0|[1-9][0-9]*)$/.test(microKobo)) {
    throw new ApiError(
      400,
      "INVALID_MONEY_INPUT",
      "microKobo must be a non-negative integer string.",
    );
  }
  const rounded = (BigInt(microKobo) + 500_000n) / 1_000_000n;
  if (rounded > MAX_SAFE) {
    throw new ApiError(
      400,
      "MONEY_LIMIT_EXCEEDED",
      "The settled amount exceeds the supported range.",
    );
  }
  return Number(rounded);
}

/** Validates a persisted non-negative integer amount in a currency's minor units. */
export function requireKoboAmount(value: unknown, fieldName = "amountKobo"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(
      400,
      "INVALID_MONEY_INPUT",
      `${fieldName} must be a non-negative integer number of kobo.`,
    );
  }
  return value;
}

export const MONEY_UNITS = {
  defaultCurrency: "USD",
  microUnitsPerMinorUnit: 1_000_000,
} as const;

/** Currency-neutral names for new code; legacy kobo exports remain compatible. */
export const cumulativeCostMinor = cumulativeCostKobo;
export const incrementalCostMinor = incrementalCostKobo;
export const accrueMicroMinor = accrueMicroKobo;
export const settleMicroMinorToMinor = settleMicroKoboToKobo;
export const requireMinorAmount = requireKoboAmount;
