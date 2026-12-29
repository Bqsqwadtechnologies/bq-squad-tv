/**
 * Search relevance and Zillionaire search tuning (PLAN.md §7 and §9.4).
 *
 * Results are ordered by how well the title matches: a title that starts with what was typed
 * first, then a word inside the title that starts with it, then a title that contains it,
 * then matches on cast, genre, category or producer. Zillionaire → Search Tuning rules can add
 * synonyms, pin a title to the top, boost titles, or hide titles for a search term.
 */

export type SearchRule = {
  id: string;
  queryTerm: string;
  synonyms: string[];
  pinnedAssetId: string | null;
  boostAssetIds: string[];
  boostMultiplier: number;
  hiddenAssetIds: string[];
  active: boolean;
};

export type SearchableTitle = {
  id: string;
  title: string;
  category?: string | null;
  genre?: string | null;
  channelTitle?: string | null;
  castNames?: string[];
};

export function normalizeSearch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 100);
}

/** Rules whose term matches what was typed (whole query, case and spacing ignored). */
export function rulesFor(query: string, rules: SearchRule[]): SearchRule[] {
  const q = normalizeSearch(query);
  if (!q) return [];
  return rules.filter((rule) => rule.active && normalizeSearch(rule.queryTerm) === q);
}

/** What was typed plus the synonyms of every matching rule. */
export function expandQuery(query: string, rules: SearchRule[]): string[] {
  const q = normalizeSearch(query);
  if (!q) return [];
  const terms = new Set([q]);
  for (const rule of rulesFor(q, rules))
    for (const synonym of rule.synonyms) {
      const s = normalizeSearch(synonym);
      if (s) terms.add(s);
    }
  return [...terms];
}

/** 0 = no match. Higher is better. */
export function textMatchScore(title: SearchableTitle, term: string): number {
  if (!term) return 0;
  const name = normalizeSearch(title.title);
  if (name === term) return 100;
  if (name.startsWith(term)) return 90;
  if (name.split(" ").some((word) => word.startsWith(term))) return 75;
  if (name.includes(term)) return 60;
  if ((title.castNames ?? []).some((cast) => normalizeSearch(cast).includes(term))) return 50;
  if (normalizeSearch(title.genre ?? "").includes(term)) return 35;
  if (normalizeSearch(title.category ?? "").includes(term)) return 30;
  if (normalizeSearch(title.channelTitle ?? "").includes(term)) return 25;
  return 0;
}

/**
 * Matching titles, best first, with tuning rules applied. A synonym match counts a little
 * less than a match on the words typed.
 */
export function rankSearchResults<T extends SearchableTitle>(
  titles: T[],
  query: string,
  rules: SearchRule[] = [],
): T[] {
  const q = normalizeSearch(query);
  if (!q) return titles;
  const terms = expandQuery(q, rules);
  const matching = rulesFor(q, rules);
  const hidden = new Set(matching.flatMap((rule) => rule.hiddenAssetIds));
  const pinned = matching.map((rule) => rule.pinnedAssetId).filter((id): id is string => !!id);
  const boosts = new Map<string, number>();
  for (const rule of matching)
    for (const id of rule.boostAssetIds)
      boosts.set(id, Math.max(boosts.get(id) ?? 1, rule.boostMultiplier));

  const scored = titles
    .filter((title) => !hidden.has(title.id))
    .map((title) => {
      let best = 0;
      for (const term of terms) {
        const score = textMatchScore(title, term) * (term === q ? 1 : 0.9);
        if (score > best) best = score;
      }
      // A pinned title is shown even if its name does not contain the words typed.
      if (best === 0 && !pinned.includes(title.id)) return null;
      return { title, score: best * (boosts.get(title.id) ?? 1) };
    })
    .filter((row): row is { title: T; score: number } => row !== null)
    .sort((a, b) => {
      const pa = pinned.indexOf(a.title.id);
      const pb = pinned.indexOf(b.title.id);
      if (pa !== pb) return (pa === -1 ? Infinity : pa) - (pb === -1 ? Infinity : pb);
      return b.score - a.score;
    });
  return scored.map((row) => row.title);
}

/** Year + ISO week, e.g. "w202652", used to count searches per week. */
export function searchWeekKey(date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `w${d.getUTCFullYear()}${String(week).padStart(2, "0")}`;
}
