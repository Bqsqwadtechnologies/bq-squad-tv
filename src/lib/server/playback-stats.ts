/**
 * Playback quality reported by the players themselves (website now; the TV app can post the
 * same body). One record per viewing: time to first frame, time spent buffering, time watched,
 * bytes downloaded, errors and the picture height. Delivery totals are built only from these
 * records; anything with no records shows as "Not measured".
 */
export type PlaybackStatRecord = {
  kind: string;
  startupMs: number | null;
  stallMs: number;
  stallCount: number;
  watchMs: number;
  bytes: number;
  errors: number;
  fatal: boolean;
  height: number | null;
  country: string | null;
  createdAt: string;
};

export type DeliverySummary = {
  sessions: number;
  averageStartupMs: number | null;
  rebufferingRatioPercent: number | null;
  errorRatePercent: number | null;
  deliveredGb: number | null;
  averageEgressMbps: number | null;
  averageBitrateMbps: number | null;
  renditions: Record<string, number>;
  viewerLocations: Array<{ country: string; sessions: number; deliveredGb: number }>;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

export function playbackRecordFromDoc(doc: Record<string, unknown>): PlaybackStatRecord {
  return {
    kind: typeof doc["kind"] === "string" ? doc["kind"] : "vod",
    startupMs: typeof doc["startupMs"] === "number" ? doc["startupMs"] : null,
    stallMs: num(doc["stallMs"]),
    stallCount: num(doc["stallCount"]),
    watchMs: num(doc["watchMs"]),
    bytes: num(doc["bytes"]),
    errors: num(doc["errors"]),
    fatal: doc["fatal"] === true,
    height: typeof doc["height"] === "number" ? doc["height"] : null,
    country: typeof doc["country"] === "string" ? doc["country"] : null,
    createdAt: typeof doc["createdAt"] === "string" ? doc["createdAt"] : "",
  };
}

export function summariseDelivery(
  records: PlaybackStatRecord[],
  windowSeconds: number,
): DeliverySummary {
  const startups = records.map((r) => r.startupMs).filter((v): v is number => v !== null);
  const watchMs = records.reduce((a, r) => a + r.watchMs, 0);
  const stallMs = records.reduce((a, r) => a + r.stallMs, 0);
  const bytes = records.reduce((a, r) => a + r.bytes, 0);
  const withBytes = records.filter((r) => r.bytes > 0 && r.watchMs > 0);
  const bytesWatched = withBytes.reduce((a, r) => a + r.bytes, 0);
  const msWatched = withBytes.reduce((a, r) => a + r.watchMs, 0);
  const renditions: Record<string, number> = {};
  const places = new Map<string, { sessions: number; bytes: number }>();
  for (const r of records) {
    if (r.height) renditions[`${r.height}p`] = (renditions[`${r.height}p`] ?? 0) + 1;
    const key = r.country ?? "Unknown";
    const place = places.get(key) ?? { sessions: 0, bytes: 0 };
    place.sessions += 1;
    place.bytes += r.bytes;
    places.set(key, place);
  }
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const gb = (b: number) => Math.round((b / 1e9) * 1000) / 1000;
  return {
    sessions: records.length,
    averageStartupMs:
      startups.length > 0
        ? Math.round(startups.reduce((a, b) => a + b, 0) / startups.length)
        : null,
    rebufferingRatioPercent:
      watchMs + stallMs > 0 ? round1((stallMs / (watchMs + stallMs)) * 100) : null,
    errorRatePercent:
      records.length > 0
        ? round1((records.filter((r) => r.fatal).length / records.length) * 100)
        : null,
    deliveredGb: bytes > 0 ? gb(bytes) : null,
    averageEgressMbps:
      bytes > 0 && windowSeconds > 0 ? round1((bytes * 8) / windowSeconds / 1e6) : null,
    averageBitrateMbps:
      msWatched > 0 ? round1((bytesWatched * 8) / (msWatched / 1000) / 1e6) : null,
    renditions,
    viewerLocations: [...places.entries()]
      .map(([country, v]) => ({ country, sessions: v.sessions, deliveredGb: gb(v.bytes) }))
      .sort((a, b) => b.sessions - a.sessions)
      .slice(0, 20),
  };
}
