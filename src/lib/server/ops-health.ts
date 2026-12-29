import type { Firestore } from "./firebase-admin";
import { readTimingSummary } from "./api-timing";

/**
 * Real platform health checks used by Zillionaire → Status page and the live operations
 * numbers. Every value is read from the database at the time of the check; anything that
 * cannot be read is reported as "unknown", never guessed.
 */
export type CheckStatus = "operational" | "degraded" | "outage" | "unknown";

export type HealthCheck = {
  id: "database" | "storage" | "payments" | "video_worker" | "uploads" | "api";
  name: string;
  status: CheckStatus;
  detail: string;
  metrics: Record<string, number | null>;
};

export type OperationsSnapshot = {
  checkedAt: string;
  checks: HealthCheck[];
  queue: {
    queued: number | null;
    processing: number | null;
    failedLast24h: number | null;
    oldestQueuedMinutes: number | null;
  };
  workers: { active: number | null; lastHeartbeatAt: string | null };
  storage: { destinations: number | null; healthy: number | null; unhealthy: number | null };
};

const MINUTE = 60_000;
type Row = Record<string, unknown> & { __id: string };

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function videoWorkerCheck(jobs: Row[] | null, now: number) {
  if (!jobs) {
    return {
      check: {
        id: "video_worker" as const,
        name: "Video processing",
        status: "unknown" as CheckStatus,
        detail: "Could not read the processing queue",
        metrics: {},
      },
      queue: { queued: null, processing: null, failedLast24h: null, oldestQueuedMinutes: null },
      workers: { active: null, lastHeartbeatAt: null },
    };
  }
  const since24h = new Date(now - 24 * 60 * MINUTE).toISOString();
  const queued = jobs.filter((j) => j["status"] === "queued");
  const processing = jobs.filter((j) => j["status"] === "processing");
  const failed = jobs.filter(
    (j) => j["status"] === "failed" && str(j["updatedAt"] ?? j["failedAt"]) >= since24h,
  );
  const heartbeats = jobs
    .map((j) => str(j["lastHeartbeatAt"]))
    .filter(Boolean)
    .sort();
  const lastHeartbeatAt = heartbeats.length > 0 ? heartbeats[heartbeats.length - 1]! : null;
  const recent = new Date(now - 15 * MINUTE).toISOString();
  const active = new Set(
    processing
      .filter((j) => str(j["lastHeartbeatAt"]) >= recent)
      .map((j) => str(j["workerId"]))
      .filter(Boolean),
  ).size;
  const oldest = queued
    .map((j) => Date.parse(str(j["queuedAt"] ?? j["createdAt"] ?? j["updatedAt"])))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b)[0];
  const oldestQueuedMinutes = oldest !== undefined ? Math.round((now - oldest) / MINUTE) : null;
  let status: CheckStatus = "operational";
  let detail = `${queued.length} waiting, ${processing.length} processing`;
  if (queued.length > 0 && active === 0 && (oldestQueuedMinutes ?? 0) >= 30) {
    status = "outage";
    detail = `${queued.length} waiting for ${oldestQueuedMinutes} min and no worker is running`;
  } else if (failed.length > 0) {
    status = "degraded";
    detail += `, ${failed.length} failed in the last 24h`;
  }
  return {
    check: {
      id: "video_worker" as const,
      name: "Video processing",
      status,
      detail,
      metrics: {
        queued: queued.length,
        processing: processing.length,
        failedLast24h: failed.length,
        activeWorkers: active,
        oldestQueuedMinutes,
      },
    },
    queue: {
      queued: queued.length,
      processing: processing.length,
      failedLast24h: failed.length,
      oldestQueuedMinutes,
    },
    workers: { active, lastHeartbeatAt },
  };
}

export function storageCheck(destinations: Row[] | null): {
  check: HealthCheck;
  storage: OperationsSnapshot["storage"];
} {
  if (!destinations) {
    return {
      check: {
        id: "storage",
        name: "Storage",
        status: "unknown",
        detail: "Could not read storage destinations",
        metrics: {},
      },
      storage: { destinations: null, healthy: null, unhealthy: null },
    };
  }
  const states = destinations.map((d) => str(d["healthStatus"]).toLowerCase() || "unknown");
  const healthy = states.filter((s) => s === "healthy").length;
  const unhealthy = states.filter((s) => s !== "healthy" && s !== "unknown").length;
  const status: CheckStatus =
    states.length === 0
      ? "unknown"
      : healthy === 0
        ? "outage"
        : unhealthy > 0
          ? "degraded"
          : "operational";
  return {
    check: {
      id: "storage",
      name: "Storage",
      status,
      detail:
        states.length === 0
          ? "No storage destinations added"
          : `${healthy} of ${states.length} destinations healthy`,
      metrics: { destinations: states.length, healthy, unhealthy },
    },
    storage: { destinations: states.length, healthy, unhealthy },
  };
}

export async function runHealthChecks(
  fs: Firestore,
  now = Date.now(),
): Promise<OperationsSnapshot> {
  const since24h = new Date(now - 24 * 60 * MINUTE).toISOString();
  const dbStarted = Date.now();
  const dbOk = await fs
    .query("platformSettings", { limit: 1 })
    .then(() => true)
    .catch(() => false);
  const dbMs = Date.now() - dbStarted;
  const [jobs, destinations, payments, waitingUploads, api] = await Promise.all([
    fs
      .queryAll("videoTranscodeJobs", { maxDocs: 20_000 })
      .then((r) => r.rows)
      .catch(() => null),
    fs
      .queryAll("storageDestinations")
      .then((r) => r.rows)
      .catch(() => null),
    fs
      .queryAll("payments", {
        filters: [{ field: "createdAt", op: "GREATER_THAN_OR_EQUAL", value: since24h }],
      })
      .then((r) => r.rows)
      .catch(() => null),
    fs
      .queryAll("contentAssets", {
        filters: [{ field: "status", op: "EQUAL", value: "uploaded_pending_transcode" }],
      })
      .then((r) => r.rows)
      .catch(() => null),
    readTimingSummary(fs, "catalog.home").catch(() => null),
  ]);

  const worker = videoWorkerCheck(jobs, now);
  const store = storageCheck(destinations);

  const paystack = Boolean(process.env["PAYSTACK_SECRET_KEY"]);
  const failedPayments = (payments ?? []).filter((p) =>
    ["failed", "abandoned"].includes(str(p["status"]).toLowerCase()),
  ).length;
  const totalPayments = payments?.length ?? 0;
  const paymentsStatus: CheckStatus = !paystack
    ? "outage"
    : payments === null
      ? "unknown"
      : totalPayments >= 5 && failedPayments / totalPayments > 0.5
        ? "degraded"
        : "operational";

  const sixHoursAgo = new Date(now - 6 * 60 * MINUTE).toISOString();
  const stuckUploads = (waitingUploads ?? []).filter(
    (a) =>
      str(a["updatedAt"] ?? a["createdAt"]) !== "" &&
      str(a["updatedAt"] ?? a["createdAt"]) < sixHoursAgo,
  ).length;

  const checks: HealthCheck[] = [
    {
      id: "database",
      name: "Database",
      status: dbOk ? (dbMs > 3000 ? "degraded" : "operational") : "outage",
      detail: dbOk ? `Reads working (${dbMs} ms)` : "Reads failing",
      metrics: { latencyMs: dbOk ? dbMs : null },
    },
    store.check,
    {
      id: "payments",
      name: "Payments (Paystack)",
      status: paymentsStatus,
      detail: !paystack
        ? "Paystack key is not set"
        : payments === null
          ? "Could not read payments"
          : `${totalPayments} payments in the last 24h, ${failedPayments} failed`,
      metrics: {
        paymentsLast24h: payments ? totalPayments : null,
        failedLast24h: payments ? failedPayments : null,
      },
    },
    worker.check,
    {
      id: "uploads",
      name: "Uploads",
      status: waitingUploads === null ? "unknown" : stuckUploads > 0 ? "degraded" : "operational",
      detail:
        waitingUploads === null
          ? "Could not read uploads"
          : `${waitingUploads.length} waiting for processing, ${stuckUploads} waiting over 6 hours`,
      metrics: {
        waiting: waitingUploads?.length ?? null,
        waitingOver6h: waitingUploads ? stuckUploads : null,
      },
    },
    {
      id: "api",
      name: "Home page API",
      status:
        !api || api.averageMs === null
          ? "unknown"
          : api.averageMs > 4000 || (api.errorRatePercent ?? 0) > 10
            ? "degraded"
            : "operational",
      detail:
        !api || api.averageMs === null
          ? "Not measured yet (no home page requests recorded in 24h)"
          : `Average ${api.averageMs} ms over ${api.requests} requests in 24h`,
      metrics: {
        averageMs: api?.averageMs ?? null,
        maxMs: api?.maxMs ?? null,
        requests: api?.requests ?? null,
        errorRatePercent: api?.errorRatePercent ?? null,
      },
    },
  ];
  return {
    checkedAt: new Date(now).toISOString(),
    checks,
    queue: worker.queue,
    workers: worker.workers,
    storage: store.storage,
  };
}

const SNAPSHOT_EVERY_MS = 5 * MINUTE;

/** Saves a check result at most every 5 minutes, for 30-day uptime. Returns the latest. */
export async function recordHealthSnapshot(
  fs: Firestore,
  now = Date.now(),
): Promise<OperationsSnapshot> {
  const snapshot = await runHealthChecks(fs, now);
  const last = await fs.getDoc("config/statusPage").catch(() => null);
  const lastAt = Date.parse(str(last?.["lastSnapshotAt"]));
  if (!Number.isFinite(lastAt) || now - lastAt >= SNAPSHOT_EVERY_MS) {
    const id = now.toString(36);
    await fs
      .setDoc("statusChecks/" + id, {
        createdAt: snapshot.checkedAt,
        checks: snapshot.checks.map((c) => ({ id: c.id, status: c.status })),
      })
      .catch(() => undefined);
    await fs
      .setDoc("config/statusPage", { ...(last ?? {}), lastSnapshotAt: snapshot.checkedAt })
      .catch(() => undefined);
  }
  return snapshot;
}

/** Share of saved checks in the window where each part was not down, as a percentage. */
export function uptimeFromSnapshots(
  snapshots: Array<Record<string, unknown>>,
): Record<string, { uptimePercent: number | null; samples: number }> {
  const totals: Record<string, { up: number; samples: number }> = {};
  for (const snap of snapshots) {
    const checks = Array.isArray(snap["checks"]) ? (snap["checks"] as unknown[]) : [];
    for (const item of checks) {
      const c = item as { id?: unknown; status?: unknown };
      if (typeof c.id !== "string" || c.status === "unknown") continue;
      const row = totals[c.id] ?? { up: 0, samples: 0 };
      row.samples += 1;
      if (c.status !== "outage") row.up += 1;
      totals[c.id] = row;
    }
  }
  return Object.fromEntries(
    Object.entries(totals).map(([id, t]) => [
      id,
      {
        uptimePercent: t.samples > 0 ? Math.round((t.up / t.samples) * 1000) / 10 : null,
        samples: t.samples,
      },
    ]),
  );
}
