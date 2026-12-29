/**
 * Ad places ("spots"): where banners and video ad cards sit on each page of the website and
 * the Android app. The Zillionaire adds, removes and moves them from the placement preview;
 * pages read them with every ad response, so changes go live without a new app build.
 *
 * - A banner spot sits in a gap between sections (`position` = gap number, 0 = top of page).
 * - A video spot is a movie card inside a row of titles (`position` = row number) at the start,
 *   middle or end of that row.
 * - Every spot shows its own share of the approved ads, newest approvals first.
 */
export type AdSpotPlatform = "web" | "android";
export type AdSpotKind = "banner" | "video";
export type AdSpotAt = "start" | "middle" | "end";

export type AdSpot = {
  id: string;
  platform: AdSpotPlatform;
  page: string;
  kind: AdSpotKind;
  position: number;
  at: AdSpotAt;
  enabled: boolean;
};

export type AdSpotPageLayout = {
  label: string;
  /** Places a banner can sit, top to bottom. */
  gaps: string[];
  /** Rows of titles a video card can sit in, top to bottom. */
  rows: string[];
  /**
   * The page from top to bottom, for the Zillionaire's preview: "g3" is gap 3, "r1" is row 1,
   * anything else is a section of the page shown as a grey block.
   */
  sequence: string[];
};

export const MAX_AD_SPOTS = 40;
export const DEFAULT_SPOT_COUNT = 10;

/** Website home rows are shared with the layout below; keep both in step with the pages. */
export const AD_SPOT_PAGES: Record<AdSpotPlatform, Record<string, AdSpotPageLayout>> = {
  web: {
    home: {
      label: "Home",
      gaps: [
        "Under the welcome and spotlight banners",
        "After welcome banner",
        "After quick access",
        "After live now",
        "After New on BQ SQWAD TV",
        "After category row 1",
        "After category row 2",
        "After category row 3",
        "After the other category rows",
        "After trending now",
        "After for you",
        "Bottom of page",
      ],
      rows: [
        "New on BQ SQWAD TV",
        "Category row 1",
        "Category row 2",
        "Category row 3",
        "Trending now",
        "For you",
      ],
      sequence: [
        "Welcome banner · Spotlight",
        "g0",
        "Top rated",
        "g1",
        "Watch time and balance · Quick access",
        "g2",
        "Continue watching · Live now",
        "g3",
        "r0",
        "g4",
        "r1",
        "g5",
        "r2",
        "g6",
        "r3",
        "g7",
        "More category rows",
        "g8",
        "r4",
        "g9",
        "r5",
        "g10",
        "Your activity",
        "g11",
      ],
    },
    movies: {
      label: "Movies",
      gaps: [
        "Top of page",
        "After 8 titles",
        "After 16 titles",
        "After 24 titles",
        "After 32 titles",
        "Bottom of page",
      ],
      rows: ["Titles 1–8", "Titles 9–16", "Titles 17–24", "Titles 25–32"],
      sequence: [
        "g0",
        "Movies title and filters",
        "r0",
        "g1",
        "r1",
        "g2",
        "r2",
        "g3",
        "r3",
        "g4",
        "More titles",
        "g5",
      ],
    },
    series: {
      label: "Series",
      gaps: [
        "Top of page",
        "After 8 titles",
        "After 16 titles",
        "After 24 titles",
        "After 32 titles",
        "Bottom of page",
      ],
      rows: ["Titles 1–8", "Titles 9–16", "Titles 17–24", "Titles 25–32"],
      sequence: [
        "g0",
        "Series title and filters",
        "r0",
        "g1",
        "r1",
        "g2",
        "r2",
        "g3",
        "r3",
        "g4",
        "More titles",
        "g5",
      ],
    },
    live_tv: {
      label: "Live TV",
      gaps: ["Top of page", "Bottom of page"],
      rows: [],
      sequence: ["g0", "Live channels and schedule", "g1"],
    },
  },
  android: {
    home: {
      label: "Home",
      gaps: [
        "Top of screen",
        "After welcome banner",
        "After quick access",
        "After join a watch party",
        "After continue watching",
        "After live now",
        "After New on BQ SQWAD TV",
        "After trending now",
        "After for you",
        "After category rows",
        "Bottom of screen",
      ],
      rows: [
        "New on BQ SQWAD TV",
        "For you",
        "Category row 1",
        "Category row 2",
        "Live now",
        "Channels",
      ],
      sequence: [
        "g0",
        "Welcome banner",
        "g1",
        "Watch time and balance · Quick access",
        "g2",
        "Join a watch party",
        "g3",
        "Continue watching",
        "g4",
        "r4",
        "g5",
        "r0",
        "g6",
        "Trending now",
        "g7",
        "r1",
        "g8",
        "r2",
        "r3",
        "g9",
        "Starting soon",
        "r5",
        "Replays",
        "g10",
      ],
    },
    library: {
      label: "Library (movies & series)",
      gaps: [
        "Top of screen",
        "After 6 titles",
        "After 12 titles",
        "After 18 titles",
        "Bottom of screen",
      ],
      rows: ["Titles 1–6", "Titles 7–12", "Titles 13–18"],
      sequence: [
        "Library title and filters",
        "g0",
        "r0",
        "g1",
        "r1",
        "g2",
        "r2",
        "g3",
        "More titles",
        "g4",
      ],
    },
    live_tv: {
      label: "Live TV",
      gaps: ["Top of screen", "After 5 channels", "Bottom of screen"],
      rows: [],
      sequence: ["Live TV title", "g0", "5 channels", "g1", "More channels", "g2"],
    },
  },
};

const spot = (
  platform: AdSpotPlatform,
  page: string,
  kind: AdSpotKind,
  position: number,
  at: AdSpotAt = "start",
): AdSpot => ({
  id: `${platform}-${page}-${kind}-${position}-${at}`,
  platform,
  page,
  kind,
  position,
  at,
  enabled: true,
});

/** 10 places on the website and 10 in the app until the Zillionaire changes them. */
export const DEFAULT_AD_SPOTS: AdSpot[] = [
  spot("web", "home", "banner", 0),
  spot("web", "home", "video", 0, "start"),
  spot("web", "home", "banner", 3),
  spot("web", "home", "video", 1, "middle"),
  spot("web", "home", "banner", 6),
  spot("web", "home", "banner", 10),
  spot("web", "movies", "banner", 0),
  spot("web", "movies", "video", 0, "middle"),
  spot("web", "series", "banner", 0),
  spot("web", "live_tv", "banner", 0),
  spot("android", "home", "banner", 0),
  spot("android", "home", "video", 0, "start"),
  spot("android", "home", "banner", 2),
  spot("android", "home", "banner", 6),
  spot("android", "home", "video", 2, "middle"),
  spot("android", "home", "banner", 10),
  spot("android", "library", "banner", 0),
  spot("android", "library", "video", 0, "start"),
  spot("android", "live_tv", "banner", 0),
  spot("android", "live_tv", "banner", 2),
];

function clean(value: unknown): AdSpot | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const platform = v["platform"] === "android" ? "android" : v["platform"] === "web" ? "web" : null;
  if (!platform) return null;
  const page = typeof v["page"] === "string" ? v["page"] : "";
  const layout = AD_SPOT_PAGES[platform][page];
  if (!layout) return null;
  const kind: AdSpotKind = v["kind"] === "video" && layout.rows.length ? "video" : "banner";
  const max = (kind === "video" ? layout.rows.length : layout.gaps.length) - 1;
  const raw =
    typeof v["position"] === "number" && Number.isFinite(v["position"]) ? v["position"] : 0;
  const at: AdSpotAt = v["at"] === "middle" || v["at"] === "end" ? v["at"] : "start";
  const id =
    typeof v["id"] === "string" && /^[\w-]{1,60}$/.test(v["id"])
      ? v["id"]
      : `${platform}-${page}-${kind}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    platform,
    page,
    kind,
    position: Math.min(Math.max(0, Math.round(raw)), Math.max(0, max)),
    at,
    enabled: v["enabled"] !== false,
  };
}

/** The saved places, or the defaults when none were saved yet. */
export function readAdSpots(raw: unknown): AdSpot[] {
  if (!Array.isArray(raw)) return DEFAULT_AD_SPOTS;
  const seen = new Set<string>();
  const result: AdSpot[] = [];
  for (const item of raw.slice(0, MAX_AD_SPOTS)) {
    const value = clean(item);
    if (!value || seen.has(value.id)) continue;
    seen.add(value.id);
    result.push(value);
  }
  return result;
}

/** Each spot's number among the platform's live spots of its kind, for sharing out the ads. */
export function numberSpots(spots: AdSpot[], platform: AdSpotPlatform) {
  const live = spots.filter((s) => s.enabled && s.platform === platform);
  const count = { banner: 0, video: 0 };
  const numbered = live.map((s) => ({ ...s, place: count[s.kind]++ }));
  return numbered.map((s) => ({ ...s, places: Math.max(1, count[s.kind]) }));
}
export type NumberedAdSpot = ReturnType<typeof numberSpots>[number];

/**
 * Spots to draw at one gap or row. A spot placed where the page has nothing right now (fewer
 * rows of titles than the layout) moves to the next place the page does have, or the last one,
 * so no paid place disappears.
 */
export function spotsAt<T extends { position: number }>(
  spots: T[],
  here: number,
  present: number[],
): T[] {
  if (!present.includes(here)) return [];
  const sorted = [...present].sort((a, b) => a - b);
  const last = sorted[sorted.length - 1];
  return spots.filter((s) => {
    if (s.position === here) return true;
    if (present.includes(s.position)) return false;
    const next = sorted.find((p) => p > s.position);
    return next === undefined ? here === last : next === here;
  });
}
