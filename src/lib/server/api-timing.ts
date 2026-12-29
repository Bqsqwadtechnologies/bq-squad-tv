import { Firestore } from "./firebase-admin";

/**
 * Real API response times. Each server instance keeps a small running total per route and
 * writes it to `apiTimings` about once a minute, so measuring adds one write per minute,
 * not one per request. The Zillionaire dashboard averages the last 24 hours.
 */
type Bucket = { count: number; totalMs: number; maxMs: number; errors: number; since: number };

const FLUSH_EVERY_MS = 60_000;
const buckets = new Map<string, Bucket>();
let flushing = false;

export function addTiming(route: string, ms: number, ok: boolean, now = Date.now()): Bucket {
  const bucket = buckets.get(route) ?? { count: 0, totalMs: 0, maxMs: 0, errors: 0, since: now };
  bucket.count += 1;
  bucket.totalMs += Math.max(0, Math.round(ms));
  bucket.maxMs = Math.max(bucket.maxMs, Math.round(ms));
  if (!ok) bucket.errors += 1;
  buckets.set(route, bucket);
  return bucket;
}

export function resetTimingsForTests(): void {
  buckets.clear();
}

async function flush(route: string, now: number): Promise<void> {
  const bucket = buckets.get(route);
  if (!bucket || bucket.count === 0 || flushing) return;
  buckets.delete(route);
  flushing = true;
  try {
    const fs = await Firestore.create();
    const id = `${route.replace(/[^A-Za-z0-9_-]/g, "_")}_${now}_${Math.random().toString(36).slice(2, 8)}`;
    await fs.setDoc("apiTimings/" + id, {
      route,
      count: bucket.count,
      totalMs: bucket.totalMs,
      maxMs: bucket.maxMs,
      errors: bucket.errors,
      windowStart: new Date(bucket.since).toISOString(),
      createdAt: new Date(now).toISOString(),
    });
  } catch {
    // Timing must never break the page it measures.
  } finally {
    flushing = false;
  }
}

export function recordApiTiming(route: string, ms: number, ok: boolean): void {
  const now = Date.now();
  const bucket = addTiming(route, ms, ok, now);
  if (now - bucket.since >= FLUSH_EVERY_MS) void flush(route, now);
}

/** Wraps a route handler so every response's time is recorded. */
export function timedHandler<A extends unknown[]>(
  route: string,
  handler: (...args: A) => Promise<Response>,
): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    const started = Date.now();
    try {
      const response = await handler(...args);
      recordApiTiming(route, Date.now() - started, response.status < 500);
      return response;
    } catch (error) {
      recordApiTiming(route, Date.now() - started, false);
      throw error;
    }
  };
}

export type TimingSummary = {
  route: string;
  requests: number;
  averageMs: number | null;
  maxMs: number | null;
  errorRatePercent: number | null;
  measuredSince: string;
};

export function summariseTimings(
  route: string,
  rows: Array<Record<string, unknown>>,
  sinceIso: string,
): TimingSummary {
  let requests = 0;
  let totalMs = 0;
  let maxMs = 0;
  let errors = 0;
  for (const row of rows) {
    if (row["route"] !== route) continue;
    const count = Number(row["count"]) || 0;
    requests += count;
    totalMs += Number(row["totalMs"]) || 0;
    maxMs = Math.max(maxMs, Number(row["maxMs"]) || 0);
    errors += Number(row["errors"]) || 0;
  }
  return {
    route,
    requests,
    averageMs: requests > 0 ? Math.round(totalMs / requests) : null,
    maxMs: requests > 0 ? maxMs : null,
    errorRatePercent: requests > 0 ? Math.round((errors / requests) * 1000) / 10 : null,
    measuredSince: sinceIso,
  };
}

export async function readTimingSummary(
  fs: Firestore,
  route: string,
  hours = 24,
): Promise<TimingSummary> {
  const sinceIso = new Date(Date.now() - hours * 3_600_000).toISOString();
  const { rows } = await fs
    .queryAll("apiTimings", {
      filters: [{ field: "createdAt", op: "GREATER_THAN_OR_EQUAL", value: sinceIso }],
      maxDocs: 20_000,
    })
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  return summariseTimings(route, rows, sinceIso);
}
