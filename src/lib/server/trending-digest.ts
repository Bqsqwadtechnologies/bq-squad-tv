import { type Firestore, encodeFields } from "./firebase-admin";
import { sendPushNotificationToTopic } from "./notifications";
import { calculateVodTrendingScore, getTrendingConfig } from "./trending";

/**
 * Every two days (owners can change `intervalHours` in config/trendingDigest) the app sends one
 * notification listing 10 movies, with the top movie's poster. It alternates between the
 * 10 trending / top-rated movies and the 10 newest movies. Phones receive it through the
 * "trending" topic the Android app subscribes to, so it is one send, not one per viewer.
 */
export const TRENDING_TOPIC = "trending";
const DIGEST_PATH = "config/trendingDigest";
const DEFAULT_INTERVAL_HOURS = 48;
const DIGEST_SIZE = 10;

export type DigestKind = "trending" | "new";
export type DigestTitle = { id: string; title: string; posterUrl: string | null; score: number };

function posterOf(a: Record<string, unknown>): string | null {
  for (const key of ["posterUrl", "thumbnailUrl", "backdropUrl"]) {
    const v = a[key];
    if (typeof v === "string" && /^https:\/\//.test(v)) return v;
  }
  return null;
}

/** Picks the 10 movies for a digest from published, playable titles. */
export function pickDigestTitles(
  assets: Array<Record<string, unknown> & { __id?: string }>,
  kind: DigestKind,
  score: (a: Record<string, unknown>) => number,
): DigestTitle[] {
  const rows = assets
    .filter((a) => a["adultOnly"] !== true && typeof a["title"] === "string" && a["title"])
    .map((a) => ({
      id: String(a.__id ?? a["id"] ?? ""),
      title: String(a["title"]),
      posterUrl: posterOf(a),
      score: kind === "new" ? Date.parse(String(a["publishedAt"] ?? a["liveAt"] ?? "")) || 0 : score(a),
    }))
    .filter((r) => r.id);
  rows.sort((x, y) => y.score - x.score);
  return rows.slice(0, DIGEST_SIZE);
}

export function digestMessage(kind: DigestKind, titles: DigestTitle[]): { title: string; body: string } {
  const list = titles.map((t, i) => `${i + 1}. ${t.title}`).join("\n");
  return kind === "new"
    ? { title: `${titles.length} new movies to watch now`, body: list }
    : { title: `Top ${titles.length} trending movies right now`, body: list };
}

export async function sendTrendingDigest(fs: Firestore, kind: DigestKind): Promise<DigestTitle[]> {
  const config = await getTrendingConfig(fs);
  const assets = await fs
    .query("contentAssets", {
      filters: [
        { field: "status", op: "EQUAL", value: "ready" },
        { field: "contentStatus", op: "EQUAL", value: "published" },
      ],
      limit: 200,
    })
    .catch(() => []);
  const titles = pickDigestTitles(assets, kind, (a) => {
    const rating = Number(a["averageRating"] || a["rating"] || 0);
    return (
      calculateVodTrendingScore(
        {
          watchMinutesPast24h: Number(a["watchMinutes"] || 0),
          uniqueViewersPast24h: Number(a["uniqueViewers"] || 0),
          completionRate: Number(a["completionRate"] || 0.6),
          ...(Date.parse(String(a["publishedAt"] ?? ""))
            ? { publishedAtMs: Date.parse(String(a["publishedAt"])) }
            : {}),
        },
        config,
      ) + (Number.isFinite(rating) ? rating * 10 : 0)
    );
  });
  if (titles.length === 0) return [];
  const message = digestMessage(kind, titles);
  await sendPushNotificationToTopic(TRENDING_TOPIC, {
    notificationId: `digest_${kind}_${Date.now().toString(36)}`,
    ...message,
    deepLink: titles[0] ? `/content/${encodeURIComponent(titles[0].id)}` : "/",
    imageUrl: titles.find((t) => t.posterUrl)?.posterUrl ?? undefined,
  });
  return titles;
}

/**
 * Sends the next digest when it is due. Safe to call from busy endpoints: the first server to
 * claim the slot sends it, it never throws, and it never sends more than once per interval.
 */
export async function maybeSendTrendingDigest(fs: Firestore, now = new Date()): Promise<void> {
  try {
    const claim = await fs.transact([DIGEST_PATH], ([doc]) => {
      if (doc?.["enabled"] === false) return { result: null, writes: [] };
      const hours = Number(doc?.["intervalHours"]) > 0 ? Number(doc?.["intervalHours"]) : DEFAULT_INTERVAL_HOURS;
      const last = Date.parse(String(doc?.["lastSentAt"] ?? ""));
      if (Number.isFinite(last) && now.getTime() - last < hours * 3_600_000) {
        return { result: null, writes: [] };
      }
      const kind: DigestKind = doc?.["lastKind"] === "trending" ? "new" : "trending";
      return {
        result: kind,
        writes: [
          {
            update: {
              name: fs.docName(DIGEST_PATH),
              fields: encodeFields({ lastSentAt: now.toISOString(), lastKind: kind }),
            },
            updateMask: { fieldPaths: ["lastSentAt", "lastKind"] },
          },
        ],
      };
    });
    if (!claim) return;
    await Promise.race([
      sendTrendingDigest(fs, claim),
      new Promise((resolve) => setTimeout(resolve, 4_000)),
    ]);
  } catch {
    // The digest must never break the request that triggered it.
  }
}
