import { Firestore } from "@/lib/server/firebase-admin";
import { minorUnitDigits } from "@/lib/server/currency";
import { usdRates } from "@/lib/server/residency";

export interface PayoutRules {
  minimumPayoutUSDMinor: number;
  minimumPayoutNGNMinor: number;
  usdToNgnRate: number;
  dualApprovalThresholdUSDMinor: number;
  dualApprovalThresholdNGNMinor: number;
  stepUpThresholdUSDMinor: number;
  stepUpThresholdNGNMinor: number;
  updatedAt?: string;
  updatedBy?: string;
  updateReason?: string;
}

export const DEFAULT_PAYOUT_RULES: PayoutRules = {
  // Producer withdrawal minimum: US$150, converted to each producer's account currency.
  // Zillionaire → Payouts → Currency & Safety Rules changes it.
  minimumPayoutUSDMinor: 15000, // $150.00
  minimumPayoutNGNMinor: 22500000, // ₦225,000.00 at 1500 rate (fallback only)
  usdToNgnRate: 1500,
  dualApprovalThresholdUSDMinor: 500000, // $5,000.00
  dualApprovalThresholdNGNMinor: 750000000, // ₦7,500,000.00
  stepUpThresholdUSDMinor: 100000, // $1,000.00
  stepUpThresholdNGNMinor: 150000000, // ₦1,500,000.00
};

export async function getPayoutRules(fs: Firestore): Promise<PayoutRules> {
  try {
    const doc = await fs.getDoc("platformSettings/payouts");
    if (!doc) return { ...DEFAULT_PAYOUT_RULES };
    return {
      minimumPayoutUSDMinor:
        typeof doc["minimumPayoutUSDMinor"] === "number" && doc["minimumPayoutUSDMinor"] > 0
          ? doc["minimumPayoutUSDMinor"]
          : DEFAULT_PAYOUT_RULES.minimumPayoutUSDMinor,
      minimumPayoutNGNMinor:
        typeof doc["minimumPayoutNGNMinor"] === "number" && doc["minimumPayoutNGNMinor"] > 0
          ? doc["minimumPayoutNGNMinor"]
          : DEFAULT_PAYOUT_RULES.minimumPayoutNGNMinor,
      usdToNgnRate:
        typeof doc["usdToNgnRate"] === "number" && doc["usdToNgnRate"] > 0
          ? doc["usdToNgnRate"]
          : DEFAULT_PAYOUT_RULES.usdToNgnRate,
      dualApprovalThresholdUSDMinor:
        typeof doc["dualApprovalThresholdUSDMinor"] === "number"
          ? doc["dualApprovalThresholdUSDMinor"]
          : DEFAULT_PAYOUT_RULES.dualApprovalThresholdUSDMinor,
      dualApprovalThresholdNGNMinor:
        typeof doc["dualApprovalThresholdNGNMinor"] === "number"
          ? doc["dualApprovalThresholdNGNMinor"]
          : DEFAULT_PAYOUT_RULES.dualApprovalThresholdNGNMinor,
      stepUpThresholdUSDMinor:
        typeof doc["stepUpThresholdUSDMinor"] === "number"
          ? doc["stepUpThresholdUSDMinor"]
          : DEFAULT_PAYOUT_RULES.stepUpThresholdUSDMinor,
      stepUpThresholdNGNMinor:
        typeof doc["stepUpThresholdNGNMinor"] === "number"
          ? doc["stepUpThresholdNGNMinor"]
          : DEFAULT_PAYOUT_RULES.stepUpThresholdNGNMinor,
      ...(typeof doc["updatedAt"] === "string" ? { updatedAt: doc["updatedAt"] } : {}),
      ...(typeof doc["updatedBy"] === "string" ? { updatedBy: doc["updatedBy"] } : {}),
      ...(typeof doc["updateReason"] === "string" ? { updateReason: doc["updateReason"] } : {}),
    };
  } catch {
    return { ...DEFAULT_PAYOUT_RULES };
  }
}

/**
 * Offline minimum for a currency. USD is the source of truth; NGN uses the
 * configured USD→NGN rate. Other currencies need a live rate, see
 * `resolveMinimumPayout`.
 */
export function getMinimumPayoutForCurrency(rules: PayoutRules, currency: string): number {
  if (currency === "USD") return rules.minimumPayoutUSDMinor;
  if (currency === "NGN") {
    return Math.ceil((rules.minimumPayoutUSDMinor / 100) * rules.usdToNgnRate) * 100;
  }
  return rules.minimumPayoutUSDMinor;
}

/**
 * The US-dollar minimum converted to `currency` at today's rate and rounded up
 * to a whole unit, so producers in every country see the same real minimum in
 * their own money. Falls back to the configured NGN rate when no live rate is
 * available; other currencies throw FX_RATE_UNAVAILABLE in that case.
 */
export async function resolveMinimumPayout(
  fs: Firestore,
  rules: PayoutRules,
  currency: string,
  ratesLoader?: (fs: Firestore, currencies: string[]) => Promise<Record<string, number>>,
): Promise<number> {
  if (currency === "USD") return rules.minimumPayoutUSDMinor;
  const digits = minorUnitDigits(currency);
  const unit = 10 ** digits;
  try {
    const load = ratesLoader ?? usdRates;
    const rates = await load(fs, ["USD", currency]);
    const toRate = rates[currency];
    const usdRate = rates["USD"] ?? 1;
    if (!toRate || toRate <= 0) throw new Error("no rate");
    const exact = (rules.minimumPayoutUSDMinor / 100 / usdRate) * toRate * unit;
    return Math.max(unit, Math.ceil(exact / unit) * unit);
  } catch (error) {
    if (currency === "NGN") return getMinimumPayoutForCurrency(rules, "NGN");
    throw error;
  }
}

export function isDualApprovalRequired(
  rules: PayoutRules,
  currency: string,
  amountMinor: number,
): boolean {
  if (currency === "USD") {
    return amountMinor >= rules.dualApprovalThresholdUSDMinor;
  }
  if (currency === "NGN") {
    return amountMinor >= rules.dualApprovalThresholdNGNMinor;
  }
  return amountMinor >= rules.dualApprovalThresholdUSDMinor;
}

export function isStepUpRequired(
  rules: PayoutRules,
  currency: string,
  amountMinor: number,
): boolean {
  if (currency === "USD") {
    return amountMinor >= rules.stepUpThresholdUSDMinor;
  }
  if (currency === "NGN") {
    return amountMinor >= rules.stepUpThresholdNGNMinor;
  }
  return amountMinor >= rules.stepUpThresholdUSDMinor;
}
