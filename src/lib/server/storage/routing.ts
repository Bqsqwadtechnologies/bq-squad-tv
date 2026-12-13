import type { StoragePurpose } from "./registry";

export type StorageCandidate = {
  id: string;
  priority: number;
  purpose: StoragePurpose | string;
  usageBytes: number | null;
  softCapBytes: number;
  healthStatus: string;
  mode: string;
  configured: boolean;
  egressHeadroomBytes: number | null;
  egressCircuitBreakerBytes?: number;
  accountGroup: string;
  accountGroupUsedBytes: number;
  accountGroupCapBytes: number;
  /** Provider region of the bucket, e.g. eu-central-003, us-west-004, africa-south1. */
  region?: string | null;
};

export type DestinationPick = { id: string; nextCursor: number };

// ISO 3166-1 alpha-2 codes grouped by the storage regions that are nearest on the network.
const AFRICA =
  "DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU YT MA MZ NA NE NG RE RW SH ST SN SC SL SO ZA SS SD TZ TG TN UG EH ZM ZW";
const EUROPE_AND_MIDDLE_EAST =
  "AD AL AT AX BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK " +
  "AE AM AZ BH GE IL IQ IR JO KW LB OM PS QA SA SY TR YE";
const NORTH_AMERICA =
  "US CA MX PR GT BZ SV HN NI CR PA CU DO HT JM BS BB TT AG DM GD KN LC VC BM KY TC VG VI AW CW SX BQ GL PM";
const SOUTH_AMERICA = "AR BO BR CL CO EC FK GF GY PE PY SR UY VE";

const NEAR_EUROPE = new Set((AFRICA + " " + EUROPE_AND_MIDDLE_EAST).split(" "));
const NEAR_NORTH_AMERICA = new Set(NORTH_AMERICA.split(" "));
const NEAR_SOUTH_AMERICA = new Set(SOUTH_AMERICA.split(" "));

/** Neutral rank used when the uploader's country or the bucket's region is unknown. */
export const NEUTRAL_REGION_RANK = 2;

/**
 * Network-distance rank of a storage region for an uploader in `countryCode` (1 = nearest).
 * Unknown countries and unknown regions get the neutral rank so routing falls back to the
 * existing round-robin behaviour instead of guessing.
 */
export function getRegionDistanceRank(
  storageRegion: string | null | undefined,
  countryCode?: string | null,
): number {
  const region = (storageRegion ?? "").trim().toLowerCase();
  const cc = (countryCode ?? "").trim().toUpperCase();
  if (!region || !/^[A-Z]{2}$/.test(cc)) return NEUTRAL_REGION_RANK;
  const isEurope = region.startsWith("eu-") || region.startsWith("europe");
  const isAfrica = region.startsWith("africa") || region.startsWith("af-");
  const isUsEastOrCanada =
    region.startsWith("us-east") || region.startsWith("ca-") || region.startsWith("northamerica-northeast");
  const isUsWest = region.startsWith("us-west");

  if (NEAR_EUROPE.has(cc)) {
    if (isEurope || isAfrica) return 1;
    if (isUsEastOrCanada) return 2;
    if (isUsWest) return 3;
    return NEUTRAL_REGION_RANK;
  }
  if (NEAR_NORTH_AMERICA.has(cc)) {
    if (isUsEastOrCanada || isUsWest) return 1;
    if (isEurope) return 2;
    if (isAfrica) return 3;
    return NEUTRAL_REGION_RANK;
  }
  if (NEAR_SOUTH_AMERICA.has(cc)) {
    if (isUsEastOrCanada) return 1;
    if (isUsWest) return 2;
    if (isEurope || isAfrica) return 3;
    return NEUTRAL_REGION_RANK;
  }
  return NEUTRAL_REGION_RANK;
}

/**
 * Selects from the lowest numbered priority group with available capacity.
 * The caller stores nextCursor in storageRouting/{purpose}; each package advances
 * one position within that group. Full or unavailable entries are skipped and
 * lower-priority groups are considered only after higher-priority groups have
 * no eligible capacity. Unknown usage and egress are never treated as zero.
 *
 * When the uploader's country is known, each priority group is narrowed to the
 * buckets in the nearest region (see getRegionDistanceRank) before the cursor
 * rotates, so uploads silently go to the closest healthy bucket with space.
 */
export function pickDestination(
  candidates: StorageCandidate[],
  incomingBytes: number,
  purpose: string,
  cursor: number,
  uploaderCountry?: string | null,
): DestinationPick | null {
  if (!Number.isSafeInteger(incomingBytes) || incomingBytes < 0 || candidates.length === 0)
    return null;

  const eligible = candidates.filter((candidate) => {
    if (
      candidate.purpose !== purpose ||
      candidate.mode !== "active" ||
      candidate.healthStatus !== "healthy" ||
      !candidate.configured ||
      candidate.usageBytes === null ||
      !Number.isSafeInteger(candidate.usageBytes) ||
      candidate.usageBytes < 0 ||
      !Number.isSafeInteger(candidate.softCapBytes) ||
      candidate.usageBytes + incomingBytes > candidate.softCapBytes ||
      !Number.isSafeInteger(candidate.accountGroupUsedBytes) ||
      !Number.isSafeInteger(candidate.accountGroupCapBytes) ||
      candidate.accountGroupUsedBytes + incomingBytes > candidate.accountGroupCapBytes
    )
      return false;

    if (purpose === "hls_streaming") {
      if (
        candidate.egressHeadroomBytes === null ||
        !Number.isSafeInteger(candidate.egressHeadroomBytes)
      )
        return false;
      const breaker = candidate.egressCircuitBreakerBytes ?? 0;
      if (candidate.egressHeadroomBytes < breaker) return false;
    }
    return true;
  });

  if (eligible.length === 0) return null;
  const priorities = [...new Set(eligible.map((item) => item.priority))].sort((a, b) => a - b);
  for (const priority of priorities) {
    const samePriority = eligible.filter((item) => item.priority === priority);
    if (samePriority.length === 0) continue;
    const ranked = samePriority.map((item) => ({
      item,
      rank: getRegionDistanceRank(item.region, uploaderCountry),
    }));
    const nearestRank = Math.min(...ranked.map((entry) => entry.rank));
    const group = ranked
      .filter((entry) => entry.rank === nearestRank)
      .map((entry) => entry.item)
      .sort((a, b) => a.id.localeCompare(b.id));
    if (group.length === 0) continue;
    const start = ((Math.trunc(cursor) % group.length) + group.length) % group.length;
    const chosen = group[start];
    if (chosen) return { id: chosen.id, nextCursor: (start + 1) % group.length };
  }
  return null;
}

export function estimateReservedBytes(sourceBytes: number, profileFactor: number): number {
  if (
    !Number.isSafeInteger(sourceBytes) ||
    sourceBytes < 1 ||
    !Number.isFinite(profileFactor) ||
    profileFactor <= 0
  ) {
    throw new RangeError("Invalid storage estimate.");
  }
  const estimate = Math.ceil(sourceBytes * profileFactor * 1.1);
  if (!Number.isSafeInteger(estimate)) throw new RangeError("Storage estimate is too large.");
  return estimate;
}

export function calculateB2FreeEgressBudget(averageStoredBytes: number): number {
  if (!Number.isSafeInteger(averageStoredBytes) || averageStoredBytes < 0) {
    throw new RangeError("Invalid average stored bytes.");
  }
  return Math.floor(averageStoredBytes * 3 * 0.8);
}

export function calculateEgressState(
  usedBytes: number,
  budgetBytes: number,
): "normal" | "warn" | "throttle" | "blocked" {
  if (
    !Number.isSafeInteger(usedBytes) ||
    usedBytes < 0 ||
    !Number.isSafeInteger(budgetBytes) ||
    budgetBytes < 0
  ) {
    throw new RangeError("Invalid egress counters.");
  }
  if (budgetBytes === 0 || usedBytes >= budgetBytes * 0.95) return "blocked";
  if (usedBytes >= budgetBytes * 0.85) return "throttle";
  if (usedBytes >= budgetBytes * 0.7) return "warn";
  return "normal";
}
