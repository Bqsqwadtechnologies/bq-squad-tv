import type { Firestore } from "./firebase-admin";
import { isAvailableInRegion } from "./region-availability";
import { isReleased } from "@/lib/title-schedule";

export type NextEpisode = {
  id: string;
  channelId: string;
  title: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
};

type Row = { id: string; season: number; episode: number; doc: Record<string, unknown> | null };

const num = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const unwrap = (doc: unknown): Record<string, unknown> | null => {
  if (!doc || typeof doc !== "object") return null;
  const d = doc as Record<string, unknown>;
  return d["data"] && typeof d["data"] === "object" ? (d["data"] as Record<string, unknown>) : d;
};

/** Orders episodes by season then episode number. Pure so it can be tested. */
export function pickNextEpisode(
  currentId: string,
  rows: Row[],
  viewerCountry: string | null,
  nowMs = Date.now(),
): NextEpisode | null {
  const sorted = [...new Map(rows.map((r) => [r.id, r])).values()].sort(
    (a, b) => a.season - b.season || a.episode - b.episode || a.id.localeCompare(b.id),
  );
  const index = sorted.findIndex((r) => r.id === currentId);
  if (index < 0) return null;
  for (const row of sorted.slice(index + 1)) {
    const doc = row.doc;
    // Every episode is approved on its own: only approved, live episodes play next.
    if (
      !doc ||
      doc["status"] !== "ready" ||
      doc["contentStatus"] !== "published" ||
      doc["deletedAt"] ||
      !isReleased(doc, nowMs) ||
      !isAvailableInRegion(doc["regionAvailability"], viewerCountry, nowMs)
    )
      continue;
    return {
      id: row.id,
      channelId: typeof doc["channelId"] === "string" ? doc["channelId"] : "",
      title:
        (typeof doc["episodeTitle"] === "string" && doc["episodeTitle"]) ||
        (typeof doc["title"] === "string" ? doc["title"] : "Next episode"),
      seasonNumber: Number.isFinite(row.season) && row.season < 1e6 ? row.season : null,
      episodeNumber: Number.isFinite(row.episode) && row.episode < 1e6 ? row.episode : null,
    };
  }
  return null;
}

/**
 * The next approved, live episode after this one in the same series, or null.
 * Works for Zillionaire series (seriesId + seasons) and producer series (series title).
 */
export async function findNextEpisode(
  fs: Firestore,
  assetId: string,
  asset: Record<string, unknown>,
  viewerCountry: string | null,
): Promise<NextEpisode | null> {
  const rows: Row[] = [];
  const seriesId = typeof asset["seriesId"] === "string" ? asset["seriesId"] : "";
  const seriesTitle = typeof asset["seriesTitle"] === "string" ? asset["seriesTitle"].trim() : "";
  const owner =
    (typeof asset["ownerUid"] === "string" && asset["ownerUid"]) ||
    (typeof asset["producerUid"] === "string" && asset["producerUid"]) ||
    "";

  if (seriesId) {
    const [series, linked] = await Promise.all([
      fs.getDoc("series/" + seriesId).catch(() => null),
      fs
        .query("contentAssets", {
          filters: [{ field: "seriesId", op: "EQUAL", value: seriesId }],
          limit: 500,
        })
        .catch(() => []),
    ]);
    const seasonNumbers = new Map<string, number>();
    const seasons = Array.isArray(unwrap(series)?.["seasons"])
      ? (unwrap(series)!["seasons"] as Array<Record<string, unknown>>)
      : [];
    const byAsset = new Map(linked.map((d) => [d.__id, d as Record<string, unknown>]));
    for (const season of seasons) {
      const seasonNumber = num(season["seasonNumber"], 1e6);
      if (typeof season["id"] === "string") seasonNumbers.set(season["id"], seasonNumber);
      for (const ep of Array.isArray(season["episodes"])
        ? (season["episodes"] as Array<Record<string, unknown>>)
        : []) {
        const videoId = typeof ep["videoAssetId"] === "string" ? ep["videoAssetId"] : "";
        if (!videoId) continue;
        rows.push({
          id: videoId,
          season: seasonNumber,
          episode: num(ep["episodeNumber"], 1e6),
          doc: byAsset.get(videoId) ?? null,
        });
      }
    }
    // Episodes linked to the series without being listed in it.
    const listed = new Set(rows.map((r) => r.id));
    const missing = rows.filter((r) => !r.doc).map((r) => r.id);
    const fetched = await Promise.all(
      missing.slice(0, 50).map((id) => fs.getDoc("contentAssets/" + id).catch(() => null)),
    );
    missing.slice(0, 50).forEach((id, i) => {
      const row = rows.find((r) => r.id === id);
      if (row) row.doc = fetched[i] ?? null;
    });
    for (const [id, doc] of byAsset) {
      if (listed.has(id)) continue;
      rows.push({
        id,
        season:
          typeof doc["seasonId"] === "string"
            ? (seasonNumbers.get(doc["seasonId"]) ?? num(doc["seasonNumber"], 1e6))
            : num(doc["seasonNumber"], 1),
        episode: num(doc["episodeNumber"], 1e6),
        doc,
      });
    }
  } else if (seriesTitle && owner) {
    const docs = await fs
      .query("contentAssets", {
        filters: [{ field: "seriesTitle", op: "EQUAL", value: seriesTitle }],
        limit: 500,
      })
      .catch(() => []);
    for (const doc of docs) {
      const docOwner =
        (typeof doc["ownerUid"] === "string" && doc["ownerUid"]) ||
        (typeof doc["producerUid"] === "string" && doc["producerUid"]) ||
        "";
      if (docOwner !== owner) continue;
      rows.push({
        id: doc.__id,
        season: num(doc["seasonNumber"], 1),
        episode: num(doc["episodeNumber"], 1e6),
        doc,
      });
    }
  }
  if (!rows.some((r) => r.id === assetId)) return null;
  return pickNextEpisode(assetId, rows, viewerCountry);
}
