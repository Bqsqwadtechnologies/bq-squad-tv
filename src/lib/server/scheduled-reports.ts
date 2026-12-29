import type { Firestore } from "./firebase-admin";
import { sendReportEmail } from "./email/brevo";
import { runHealthChecks } from "./ops-health";
import { readTimingSummary } from "./api-timing";

export type ReportType = "platform_summary" | "status";
export type Frequency = "daily" | "weekly" | "monthly";

export type ReportSchedule = {
  id: string;
  name: string;
  reportType: ReportType;
  frequency: Frequency;
  hourUtc: number;
  recipients: string[];
  active: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastResult: string | null;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function scheduleFromDoc(doc: Record<string, unknown> & { __id?: string }): ReportSchedule {
  const type = str(doc["reportType"]);
  const freq = str(doc["frequency"]);
  return {
    id: str(doc["__id"]),
    name: str(doc["name"]),
    reportType: type === "status" ? "status" : "platform_summary",
    frequency: freq === "daily" || freq === "monthly" ? freq : "weekly",
    hourUtc: typeof doc["hourUtc"] === "number" ? doc["hourUtc"] : 7,
    recipients: Array.isArray(doc["recipients"])
      ? (doc["recipients"] as unknown[]).filter((r): r is string => typeof r === "string")
      : [],
    active: doc["active"] === true,
    nextRunAt: str(doc["nextRunAt"]) || null,
    lastRunAt: str(doc["lastRunAt"]) || null,
    lastResult: str(doc["lastResult"]) || null,
  };
}

/** Next send time after `from`: daily at the hour, weekly on Mondays, monthly on the 1st (UTC). */
export function nextRunAfter(frequency: Frequency, hourUtc: number, from: Date): Date {
  const d = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hourUtc),
  );
  if (frequency === "daily") {
    if (d <= from) d.setUTCDate(d.getUTCDate() + 1);
    return d;
  }
  if (frequency === "weekly") {
    const add = (8 - d.getUTCDay()) % 7; // days until Monday
    d.setUTCDate(d.getUTCDate() + add);
    if (d <= from) d.setUTCDate(d.getUTCDate() + 7);
    return d;
  }
  d.setUTCDate(1);
  if (d <= from) d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
}

/** Report period in days for each frequency. */
export function periodDays(frequency: Frequency): number {
  return frequency === "daily" ? 1 : frequency === "weekly" ? 7 : 30;
}

const naira = (minor: number) =>
  "₦" +
  (minor / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Builds the report from exact database totals for the period ending `now`. */
export async function buildReport(
  fs: Firestore,
  schedule: Pick<ReportSchedule, "reportType" | "frequency" | "name">,
  now = new Date(),
): Promise<{ subject: string; heading: string; rows: Array<[string, string]>; note: string }> {
  const days = periodDays(schedule.frequency);
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const label = `last ${days === 1 ? "24 hours" : `${days} days`}`;
  if (schedule.reportType === "status") {
    const health = await runHealthChecks(fs, now.getTime());
    return {
      subject: `BQ SQWAD TV status — ${schedule.name}`,
      heading: `System status at ${now.toUTCString()}`,
      rows: health.checks.map((c) => [c.name, `${c.status} — ${c.detail}`]),
      note: "Live checks from the Zillionaire status page.",
    };
  }
  const inPeriod = [{ field: "createdAt", op: "GREATER_THAN_OR_EQUAL" as const, value: since }];
  const [users, newUsers, payments, payouts, published, api] = await Promise.all([
    fs.queryAll("users"),
    fs.queryAll("users", { filters: inPeriod }),
    fs.queryAll("payments", { filters: inPeriod }),
    fs.queryAll("payouts", { filters: inPeriod }),
    fs.queryAll("contentAssets", { filters: inPeriod }),
    readTimingSummary(fs, "catalog.home", Math.min(days * 24, 24 * 30)).catch(() => null),
  ]);
  const ok = payments.rows.filter((p) => p["status"] === "success" || p["status"] === "completed");
  const paidOut = payouts.rows.filter((p) => p["status"] === "settled" || p["status"] === "paid");
  const sum = (rows: Array<Record<string, unknown>>) =>
    rows.reduce((a, r) => a + (Number(r["amountMinor"]) || 0), 0);
  const incomplete = [users, newUsers, payments, payouts, published].some((r) => !r.complete);
  return {
    subject: `BQ SQWAD TV report — ${schedule.name}`,
    heading: `Platform summary, ${label}`,
    rows: [
      ["Total accounts", String(users.rows.length)],
      ["New accounts", String(newUsers.rows.length)],
      ["Successful payments", `${ok.length} (${naira(sum(ok))})`],
      ["Failed or abandoned payments", String(payments.rows.length - ok.length)],
      ["Payouts paid", `${paidOut.length} (${naira(sum(paidOut))})`],
      ["Titles added", String(published.rows.length)],
      [
        "Home page average response",
        api && api.averageMs !== null
          ? `${api.averageMs} ms over ${api.requests} requests`
          : "Not measured",
      ],
    ],
    note: incomplete
      ? "Some lists were too large to read in full; those figures are lower limits."
      : `Exact totals from ${since} to ${now.toISOString()}.`,
  };
}

/** Sends every active schedule whose time has come, then moves it to its next time. */
export async function runDueReports(
  fs: Firestore,
  now = new Date(),
): Promise<{ due: number; sent: number; failed: number }> {
  const { rows } = await fs.queryAll("scheduledReports", {
    filters: [{ field: "active", op: "EQUAL", value: true }],
  });
  let due = 0;
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const schedule = scheduleFromDoc(row);
    if (!schedule.nextRunAt || Date.parse(schedule.nextRunAt) > now.getTime()) continue;
    due += 1;
    // Claim it first so two overlapping runs cannot both send it.
    const next = nextRunAfter(schedule.frequency, schedule.hourUtc, now).toISOString();
    await fs.setDoc("scheduledReports/" + schedule.id, {
      ...row,
      __id: undefined,
      nextRunAt: next,
    });
    const result = await deliverReport(fs, schedule, now);
    await fs.setDoc("scheduledReports/" + schedule.id, {
      ...row,
      __id: undefined,
      nextRunAt: next,
      lastRunAt: now.toISOString(),
      lastResult: result,
    });
    if (result.startsWith("Sent")) sent += 1;
    else failed += 1;
  }
  return { due, sent, failed };
}

export async function deliverReport(
  fs: Firestore,
  schedule: ReportSchedule,
  now = new Date(),
): Promise<string> {
  try {
    const report = await buildReport(fs, schedule, now);
    let delivered = 0;
    const errors: string[] = [];
    for (const to of schedule.recipients) {
      try {
        await sendReportEmail({ to, ...report });
        delivered += 1;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : "send failed");
      }
    }
    return delivered === schedule.recipients.length
      ? `Sent to ${delivered} recipient${delivered === 1 ? "" : "s"}`
      : `Failed for ${schedule.recipients.length - delivered} of ${schedule.recipients.length}: ${errors[0] ?? ""}`;
  } catch (error) {
    return "Failed: " + (error instanceof Error ? error.message : "could not build the report");
  }
}
