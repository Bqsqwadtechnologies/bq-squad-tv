/**
 * Server storage for home-screen discovery and search tuning (PLAN.md §6, §7, §9.4).
 *
 * - `platformSettings/discovery`: how many ratings a title needs before it is ranked.
 * - `searchTuningRules/{id}`: Zillionaire → Search Tuning rules (synonyms, pin, boost, hide).
 * - `searchTerms/{id}`: how often each search was made, per ISO week, for popular searches.
 */
import type { Firestore } from "@/lib/server/firebase-admin";
import { DEFAULT_TOP_RATED_MIN_RATINGS } from "@/lib/discovery/ranking";
import { normalizeSearch, searchWeekKey, type SearchRule } from "@/lib/discovery/search";

export type DiscoverySettings = { topRatedMinRatings: number };

export async function getDiscoverySettings(
  fs: Pick<Firestore, "getDoc">,
): Promise<DiscoverySettings> {
  const doc = await fs.getDoc("platformSettings/discovery").catch(() => null);
  const min = Number(doc?.["topRatedMinRatings"]);
  return {
    topRatedMinRatings:
      Number.isInteger(min) && min >= 1 && min <= 1000 ? min : DEFAULT_TOP_RATED_MIN_RATINGS,
  };
}

const strings = (value: unknown, max = 50): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "").slice(0, max)
    : [];

export function searchRuleFromDoc(doc: Record<string, unknown> & { __id: string }): SearchRule {
  const boost = Number(doc["boostMultiplier"]);
  return {
    id: doc.__id,
    queryTerm: typeof doc["queryTerm"] === "string" ? doc["queryTerm"] : "",
    synonyms: strings(doc["synonyms"]),
    pinnedAssetId:
      typeof doc["pinnedAssetId"] === "string" && doc["pinnedAssetId"]
        ? doc["pinnedAssetId"]
        : null,
    boostAssetIds: strings(doc["boostAssetIds"]),
    boostMultiplier: Number.isFinite(boost) && boost >= 1 && boost <= 5 ? boost : 1,
    hiddenAssetIds: strings(doc["hiddenAssetIds"]),
    active: doc["active"] !== false,
  };
}

export async function listSearchRules(fs: Pick<Firestore, "query">): Promise<SearchRule[]> {
  const rows = await fs.query("searchTuningRules", { limit: 500 }).catch(() => []);
  return rows.map(searchRuleFromDoc).filter((rule) => rule.queryTerm !== "");
}

/** Firestore-safe document id for a search term. */
export function searchTermId(term: string): string {
  const normalized = normalizeSearch(term);
  let hash = 0;
  for (const ch of normalized) hash = (Math.imul(hash, 31) + ch.codePointAt(0)!) >>> 0;
  const slug = normalized.replace(/[^a-z0-9]+/g, "-").slice(0, 60) || "term";
  return `${slug}-${hash.toString(36)}`;
}

/** Count one finished search (2–60 characters). Best effort: never breaks the search. */
export async function recordSearch(
  fs: Pick<Firestore, "commit" | "docName">,
  term: string,
  now = new Date(),
): Promise<void> {
  const normalized = normalizeSearch(term);
  if (normalized.length < 2 || normalized.length > 60) return;
  const name = fs.docName("searchTerms/" + searchTermId(normalized));
  const week = searchWeekKey(now);
  await fs
    .commit([
      {
        update: {
          name,
          fields: {
            term: { stringValue: normalized },
            lastSearchedAt: { stringValue: now.toISOString() },
          },
        },
        updateMask: { fieldPaths: ["term", "lastSearchedAt"] },
      },
      {
        transform: {
          document: name,
          fieldTransforms: [
            { fieldPath: "count", increment: { integerValue: "1" } },
            { fieldPath: `weeks.${week}`, increment: { integerValue: "1" } },
          ],
        },
      },
    ])
    .catch(() => undefined);
}

export type SearchTermCount = { term: string; thisWeek: number; total: number };

/** Most searched terms this week (falls back to all-time when the week is quiet). */
export async function popularSearchTerms(
  fs: Pick<Firestore, "query">,
  limit = 8,
  now = new Date(),
): Promise<SearchTermCount[]> {
  const rows = await fs.query("searchTerms", { limit: 500 }).catch(() => []);
  const week = searchWeekKey(now);
  const counts = rows
    .map((row) => {
      const weeks = row["weeks"] && typeof row["weeks"] === "object" ? row["weeks"] : {};
      return {
        term: typeof row["term"] === "string" ? row["term"] : "",
        thisWeek: Math.max(0, Number((weeks as Record<string, unknown>)[week]) || 0),
        total: Math.max(0, Number(row["count"]) || 0),
      };
    })
    .filter((row) => row.term.length >= 2);
  return counts.sort((a, b) => b.thisWeek - a.thisWeek || b.total - a.total).slice(0, limit);
}

/** This week's search count for each term (for Search Tuning). */
export async function weeklySearchCounts(
  fs: Pick<Firestore, "query">,
  now = new Date(),
): Promise<Map<string, number>> {
  const all = await popularSearchTerms(fs, 500, now);
  return new Map(all.map((row) => [row.term, row.thisWeek]));
}
