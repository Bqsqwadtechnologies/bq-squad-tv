import { describe, expect, it } from "vitest";
import { summariseDelivery, playbackRecordFromDoc } from "./playback-stats";
import { summariseTimings } from "./api-timing";
import { storageCheck, uptimeFromSnapshots, videoWorkerCheck } from "./ops-health";
import { nextRunAfter } from "./scheduled-reports";
import { announcementFromDoc, isLive } from "./announcements";

describe("delivery summary", () => {
  it("computes start time, rebuffering, errors and data from player reports", () => {
    const records = [
      {
        startupMs: 1000,
        stallMs: 1000,
        watchMs: 9000,
        bytes: 10_000_000,
        fatal: false,
        height: 720,
        country: "NG",
      },
      {
        startupMs: 3000,
        stallMs: 0,
        watchMs: 10_000,
        bytes: 0,
        fatal: true,
        height: 1080,
        country: "NG",
      },
    ].map((r) => playbackRecordFromDoc({ ...r, stallCount: 1, errors: 0, createdAt: "x" }));
    const s = summariseDelivery(records, 86_400);
    expect(s.averageStartupMs).toBe(2000);
    expect(s.rebufferingRatioPercent).toBe(5);
    expect(s.errorRatePercent).toBe(50);
    expect(s.deliveredGb).toBe(0.01);
    expect(s.renditions).toEqual({ "720p": 1, "1080p": 1 });
    expect(s.viewerLocations[0]).toEqual({ country: "NG", sessions: 2, deliveredGb: 0.01 });
  });
  it("reports nothing measured when there are no reports", () => {
    const s = summariseDelivery([], 86_400);
    expect(s.averageStartupMs).toBeNull();
    expect(s.deliveredGb).toBeNull();
  });
});

describe("api timing", () => {
  it("averages saved buckets for one route", () => {
    const s = summariseTimings(
      "catalog.home",
      [
        { route: "catalog.home", count: 2, totalMs: 400, maxMs: 300, errors: 0 },
        { route: "catalog.home", count: 2, totalMs: 200, maxMs: 120, errors: 1 },
        { route: "other", count: 9, totalMs: 9000, maxMs: 9000, errors: 9 },
      ],
      "since",
    );
    expect(s).toMatchObject({ requests: 4, averageMs: 150, maxMs: 300, errorRatePercent: 25 });
  });
});

describe("health checks", () => {
  const now = Date.parse("2026-12-29T12:00:00Z");
  it("flags an outage when videos wait 30+ minutes with no worker", () => {
    const r = videoWorkerCheck(
      [{ __id: "a", status: "queued", queuedAt: "2026-12-29T11:00:00Z" }],
      now,
    );
    expect(r.check.status).toBe("outage");
    expect(r.queue.oldestQueuedMinutes).toBe(60);
  });
  it("counts running workers from recent check-ins", () => {
    const r = videoWorkerCheck(
      [
        {
          __id: "a",
          status: "processing",
          workerId: "w1",
          lastHeartbeatAt: "2026-12-29T11:58:00Z",
        },
      ],
      now,
    );
    expect(r.workers.active).toBe(1);
    expect(r.check.status).toBe("operational");
  });
  it("reports storage health", () => {
    expect(
      storageCheck([
        { __id: "a", healthStatus: "healthy" },
        { __id: "b", healthStatus: "degraded" },
      ]).check.status,
    ).toBe("degraded");
  });
  it("computes uptime from saved checks", () => {
    const up = uptimeFromSnapshots([
      { checks: [{ id: "database", status: "operational" }] },
      { checks: [{ id: "database", status: "outage" }] },
      { checks: [{ id: "database", status: "unknown" }] },
    ]);
    expect(up["database"]).toEqual({ uptimePercent: 50, samples: 2 });
  });
});

describe("report schedule", () => {
  const from = new Date("2026-12-29T10:00:00Z"); // a Tuesday
  it("daily runs at the next hour", () => {
    expect(nextRunAfter("daily", 7, from).toISOString()).toBe("2026-12-30T07:00:00.000Z");
    expect(nextRunAfter("daily", 11, from).toISOString()).toBe("2026-12-29T11:00:00.000Z");
  });
  it("weekly runs on Monday", () => {
    expect(nextRunAfter("weekly", 7, from).toISOString()).toBe("2027-01-04T07:00:00.000Z");
  });
  it("monthly runs on the 1st", () => {
    expect(nextRunAfter("monthly", 7, from).toISOString()).toBe("2027-01-01T07:00:00.000Z");
  });
});

describe("announcements", () => {
  it("shows only switched-on announcements inside their dates", () => {
    const base = {
      __id: "a",
      title: "t",
      message: "m",
      active: true,
      startDate: "2026-12-01T00:00:00Z",
    };
    const now = Date.parse("2026-12-29T00:00:00Z");
    expect(isLive(announcementFromDoc(base), now)).toBe(true);
    expect(isLive(announcementFromDoc({ ...base, endDate: "2026-12-10T00:00:00Z" }), now)).toBe(
      false,
    );
    expect(isLive(announcementFromDoc({ ...base, active: false }), now)).toBe(false);
    expect(isLive(announcementFromDoc({ ...base, startDate: "2027-01-01T00:00:00Z" }), now)).toBe(
      false,
    );
  });
});
