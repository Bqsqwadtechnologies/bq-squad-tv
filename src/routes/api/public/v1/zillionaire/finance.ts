import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser, parseBody } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { getNextPayoutWindow } from "@/lib/payout-calendar";
import { summarizeEarnings } from "@/lib/server/finance-earnings";

/** Producer and platform earning rows written by billed viewing sessions. */
async function loadEarningRows(fs: Firestore): Promise<Record<string, unknown>[]> {
  const [producer, platform] = await Promise.all([
    fs
      .query("ledger", {
        filters: [{ field: "kind", op: "EQUAL", value: "producer_earning" }],
        limit: 5000,
      })
      .catch(() => []),
    fs
      .query("ledger", {
        filters: [{ field: "kind", op: "EQUAL", value: "platform_earning" }],
        limit: 5000,
      })
      .catch(() => []),
  ]);
  return [...producer, ...platform];
}

export type AnomalyFlag = {
  id: string;
  type: "TOPUP_SURGE" | "REPEATED_REVERSALS" | "HIGH_VALUE_DEBIT" | "VELOCITY_SPIKE";
  severity: "HIGH" | "MEDIUM" | "LOW";
  targetUid: string;
  description: string;
  detectedAt: string;
  status: "OPEN" | "DISMISSED";
  dismissedBy?: string | undefined;
  dismissedReason?: string | undefined;
};

export type ReconciliationException = {
  id: string;
  paymentId: string;
  reference: string;
  uid: string;
  amountMinor: number;
  currency: string;
  gateway: string;
  issue: "UNRECONCILED_GATEWAY" | "AMOUNT_MISMATCH" | "CHARGEBACK_CLAIM" | "ORPHANED_CREDIT";
  details: string;
  chargebackNotes?: Array<{ note: string; authorUid: string; createdAt: string }>;
  status: "PENDING" | "RESOLVED" | "UNDER_REVIEW";
  createdAt: string;
  resolvedAt?: string | undefined;
  resolvedBy?: string | undefined;
  resolutionNote?: string | undefined;
};

export type LockedPeriod = {
  period: string; // YYYY-MM
  lockedAt: string;
  lockedBy: string;
  grossRevenueMinor: number;
  producerShareMinor: number;
  platformShareMinor: number;
  payoutsMinor: number;
  reason: string;
  status: "LOCKED";
};

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("LOCK_PERIOD"),
    period: z.string().regex(/^\d{4}-\d{2}$/, "Period must be in YYYY-MM format"),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("ADD_CHARGEBACK_NOTE"),
    paymentId: z.string().trim().min(3).max(100),
    note: z.string().trim().min(3).max(1000),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("ISSUE_REFUND"),
    paymentId: z.string().trim().min(3).max(100),
    amountMinor: z.number().int().positive(),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("RESOLVE_EXCEPTION"),
    exceptionId: z.string().trim().min(3).max(100),
    resolution: z.string().trim().min(3).max(1000),
    reason: z.string().trim().min(3).max(1000),
  }),
  z.object({
    action: z.literal("DISMISS_ANOMALY"),
    anomalyId: z.string().trim().min(3).max(100),
    reason: z.string().trim().min(3).max(1000),
  }),
]);

export const Route = createFileRoute("/api/public/v1/zillionaire/finance")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "finance");

          const url = new URL(request.url);
          const range = url.searchParams.get("range") || "30d";
          const ledgerQuery = url.searchParams.get("q")?.toLowerCase().trim();
          const ledgerKind = url.searchParams.get("kind")?.toLowerCase().trim();

          // 1. Fetch raw payments, payouts, wallets, channels, and ledger records
          const [
            paymentsRaw,
            payoutsRaw,
            walletsRaw,
            channelsRaw,
            ledgerRaw,
            lockedPeriodsRaw,
            earningRows,
            exceptionsRaw,
            anomaliesRaw,
          ] = await Promise.all([
            fs
              .query("payments", { orderByField: "createdAt", descending: true, limit: 300 })
              .catch(() => []),
            fs
              .query("payouts", { orderByField: "createdAt", descending: true, limit: 200 })
              .catch(() => []),
            fs.query("wallets", { limit: 500 }).catch(() => []),
            fs.query("channels", { limit: 100 }).catch(() => []),
            fs
              .query("ledger", { orderByField: "createdAt", descending: true, limit: 200 })
              .catch(() => []),
            fs
              .query("financialPeriods", { orderByField: "period", descending: true, limit: 50 })
              .catch(() => []),
            loadEarningRows(fs),
            fs
              .query("reconciliationExceptions", {
                orderByField: "createdAt",
                descending: true,
                limit: 100,
              })
              .catch(() => []),
            fs
              .query("financeAnomalies", {
                orderByField: "detectedAt",
                descending: true,
                limit: 100,
              })
              .catch(() => []),
          ]);

          // Calculate wallet liability total across all viewer wallets
          let walletLiabilityMinor = 0;
          for (const w of walletsRaw) {
            const bal =
              typeof w["balanceMinor"] === "number" && Number.isSafeInteger(w["balanceMinor"])
                ? w["balanceMinor"]
                : 0;
            if (bal > 0) walletLiabilityMinor += bal;
          }

          // Channels mapping
          const channelNames = new Map<string, string>();
          for (const c of channelsRaw) {
            const id = String(c.__id || c["id"] || "");
            const name = String(c["title"] || c["name"] || id);
            channelNames.set(id, name);
          }

          // 2. Revenue calculation from the recorded viewing split (producer_earning and
          // platform_earning ledger rows), never an assumed percentage.
          const now = new Date();
          const daysCount = range === "7d" ? 7 : range === "90d" ? 90 : 30;
          const fromDate = new Date(now.getTime() - (daysCount - 1) * 86400000);
          const fromIso = fromDate.toISOString().slice(0, 10);
          const earnings = summarizeEarnings(earningRows, { currency: "NGN", fromIso });
          const grossRevenueMinor = earnings.grossMinor;
          const producerShareMinor = earnings.producerMinor;
          const platformShareMinor = earnings.platformMinor;
          // Money viewers paid in (completed wallet top-ups) in the same period.
          const cashReceivedMinor = paymentsRaw
            .filter(
              (p) =>
                p["status"] === "COMPLETED" &&
                !p["reversed"] &&
                String(p["currency"] || "NGN").toUpperCase() === "NGN" &&
                typeof p["createdAt"] === "string" &&
                p["createdAt"] >= fromIso,
            )
            .reduce(
              (acc, p) =>
                acc +
                (typeof p["amountMinor"] === "number" && p["amountMinor"] > 0
                  ? p["amountMinor"]
                  : 0),
              0,
            );

          const dayRevMap = new Map<
            string,
            {
              date: string;
              grossMinor: number;
              producerMinor: number;
              platformMinor: number;
              txCount: number;
            }
          >();
          for (let i = daysCount - 1; i >= 0; i--) {
            const dateStr = new Date(now.getTime() - i * 86400000).toISOString().slice(0, 10);
            const day = earnings.byDay.get(dateStr);
            dayRevMap.set(dateStr, {
              date: dateStr,
              grossMinor: day?.grossMinor ?? 0,
              producerMinor: day?.producerMinor ?? 0,
              platformMinor: day?.platformMinor ?? 0,
              txCount: day?.txCount ?? 0,
            });
          }
          const channelRevMap = new Map(
            Array.from(earnings.byChannel.values()).map((entry) => [
              entry.channelId,
              {
                ...entry,
                channelName:
                  entry.channelId === "unattributed"
                    ? "Older records (channel not recorded)"
                    : channelNames.get(entry.channelId) || entry.channelId,
              },
            ]),
          );

          // 3. Ledger explorer entries
          let ledgerEntries = ledgerRaw.map((row) => ({
            id: String(row.__id || row["id"] || crypto.randomUUID()),
            uid: String(row["uid"] || "unknown"),
            description: String(row["description"] || "Wallet adjustment"),
            amountMinor: typeof row["amountMinor"] === "number" ? row["amountMinor"] : 0,
            kind: String(row["kind"] || "adjustment"),
            currency: String(row["currency"] || "NGN"),
            createdAt: String(row["createdAt"] || new Date().toISOString()),
            reference: String(row["reference"] || row["paymentId"] || "N/A"),
          }));

          if (ledgerQuery) {
            ledgerEntries = ledgerEntries.filter(
              (e) =>
                e.uid.toLowerCase().includes(ledgerQuery) ||
                e.description.toLowerCase().includes(ledgerQuery) ||
                e.reference.toLowerCase().includes(ledgerQuery),
            );
          }
          if (ledgerKind && ledgerKind !== "all") {
            ledgerEntries = ledgerEntries.filter((e) => e.kind.toLowerCase() === ledgerKind);
          }

          // 4. Reconciliation Exceptions Queue
          const reconciliationExceptions: ReconciliationException[] = exceptionsRaw.map((e) => ({
            id: String(e.__id || e["id"] || ""),
            paymentId: String(e["paymentId"] || ""),
            reference: String(e["reference"] || ""),
            uid: String(e["uid"] || ""),
            amountMinor: typeof e["amountMinor"] === "number" ? e["amountMinor"] : 0,
            currency: String(e["currency"] || "NGN"),
            gateway: String(e["gateway"] || "Paystack"),
            issue: (e["issue"] as ReconciliationException["issue"]) || "UNRECONCILED_GATEWAY",
            details: String(e["details"] || "Mismatched gateway state"),
            chargebackNotes: Array.isArray(e["chargebackNotes"]) ? e["chargebackNotes"] : [],
            status: (e["status"] as ReconciliationException["status"]) || "PENDING",
            createdAt: String(e["createdAt"] || new Date().toISOString()),
            resolvedAt: typeof e["resolvedAt"] === "string" ? e["resolvedAt"] : undefined,
            resolvedBy: typeof e["resolvedBy"] === "string" ? e["resolvedBy"] : undefined,
            resolutionNote:
              typeof e["resolutionNote"] === "string" ? e["resolutionNote"] : undefined,
          }));

          // 5. Month-end close & locked periods
          const lockedPeriods: LockedPeriod[] = lockedPeriodsRaw.map((p) => ({
            period: String(p["period"] || p.__id || ""),
            lockedAt: String(p["lockedAt"] || ""),
            lockedBy: String(p["lockedBy"] || ""),
            grossRevenueMinor:
              typeof p["grossRevenueMinor"] === "number" ? p["grossRevenueMinor"] : 0,
            producerShareMinor:
              typeof p["producerShareMinor"] === "number" ? p["producerShareMinor"] : 0,
            platformShareMinor:
              typeof p["platformShareMinor"] === "number" ? p["platformShareMinor"] : 0,
            payoutsMinor: typeof p["payoutsMinor"] === "number" ? p["payoutsMinor"] : 0,
            reason: String(p["reason"] || "Month-end close"),
            status: "LOCKED",
          }));

          // 6. Upcoming payout calendar, from real payout requests still waiting to be paid.
          // Payouts run between the 30th and the 1st of each month.
          const OPEN_PAYOUT_STATUSES = new Set(["REQUESTED", "PENDING", "REVIEW", "APPROVED"]);
          const openPayouts = payoutsRaw.filter((p) =>
            OPEN_PAYOUT_STATUSES.has(String(p["status"] || "").toUpperCase()),
          );
          const payoutWindow = getNextPayoutWindow(now);
          const payoutCalendar =
            openPayouts.length === 0
              ? []
              : [
                  {
                    cycleId: `cycle_${payoutWindow.cycleStartIso.slice(0, 10)}`,
                    periodLabel: `Payout window ${payoutWindow.nextPayoutDateFormatted}`,
                    cutoffDate: payoutWindow.cycleStartIso.slice(0, 10),
                    payoutDate: payoutWindow.cycleEndIso.slice(0, 10),
                    estimatedAmountMinor: openPayouts
                      .filter((p) => String(p["currency"] || "NGN").toUpperCase() === "NGN")
                      .reduce(
                        (acc, p) =>
                          acc + (typeof p["amountMinor"] === "number" ? p["amountMinor"] : 0),
                        0,
                      ),
                    eligibleProducersCount: new Set(
                      openPayouts.map((p) => String(p["uid"] || p["producerUid"] || p.__id)),
                    ).size,
                    status: payoutWindow.isWindowActive ? "IN_PROGRESS" : "UPCOMING",
                  },
                ];

          // 7. Anomaly detection flags
          const anomalyFlags: AnomalyFlag[] = anomaliesRaw.map((a) => ({
            id: String(a.__id || a["id"] || ""),
            type: (a["type"] as AnomalyFlag["type"]) || "VELOCITY_SPIKE",
            severity: (a["severity"] as AnomalyFlag["severity"]) || "MEDIUM",
            targetUid: String(a["targetUid"] || ""),
            description: String(a["description"] || ""),
            detectedAt: String(a["detectedAt"] || new Date().toISOString()),
            status: (a["status"] as AnomalyFlag["status"]) || "OPEN",
            dismissedBy: typeof a["dismissedBy"] === "string" ? a["dismissedBy"] : undefined,
            dismissedReason:
              typeof a["dismissedReason"] === "string" ? a["dismissedReason"] : undefined,
          }));

          return Response.json({
            metrics: {
              grossRevenueMinor,
              producerShareMinor,
              platformShareMinor,
              walletLiabilityMinor,
              cashReceivedMinor,
              billedSessions: earnings.sessionCount,
              unsettledPayoutsMinor: openPayouts
                .filter((p) => String(p["currency"] || "NGN").toUpperCase() === "NGN")
                .reduce(
                  (acc, p) => acc + (typeof p["amountMinor"] === "number" ? p["amountMinor"] : 0),
                  0,
                ),
              currency: "NGN",
            },
            revenueByDay: Array.from(dayRevMap.values()),
            revenueByChannel: Array.from(channelRevMap.values()),
            ledgerEntries,
            reconciliationExceptions,
            lockedPeriods,
            payoutCalendar,
            anomalyFlags,
            generatedAt: now.toISOString(),
          });
        } catch (error) {
          return errorBody(error);
        }
      },

      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "finance");

          const body = await parseBody(request, actionSchema);

          if (body.action === "LOCK_PERIOD") {
            const period = body.period;
            const existing = await fs.getDoc(`financialPeriods/${period}`);
            if (existing && existing["status"] === "LOCKED") {
              throw new ApiError(
                400,
                "PERIOD_ALREADY_LOCKED",
                `Financial period ${period} is already closed and locked.`,
              );
            }

            const year = Number(period.slice(0, 4));
            const month = Number(period.slice(5, 7));
            const periodStart = new Date(Date.UTC(year, month - 1, 1)).toISOString();
            const periodEnd = new Date(Date.UTC(year, month, 1)).toISOString();
            const periodEarnings = summarizeEarnings(await loadEarningRows(fs), {
              currency: "NGN",
              fromIso: periodStart,
              toIso: periodEnd,
            });
            const periodGross = periodEarnings.grossMinor;
            const periodProducer = periodEarnings.producerMinor;
            const periodPlatform = periodEarnings.platformMinor;

            const record: LockedPeriod = {
              period,
              lockedAt: new Date().toISOString(),
              lockedBy: user.uid,
              grossRevenueMinor: periodGross,
              producerShareMinor: periodProducer,
              platformShareMinor: periodPlatform,
              payoutsMinor: periodProducer,
              reason: body.reason,
              status: "LOCKED",
            };

            await fs.setDoc(`financialPeriods/${period}`, record);

            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "finance.lock_period",
              targetType: "financial_period",
              targetId: period,
              reason: body.reason,
              after: record,
            });

            return Response.json({ success: true, period: record });
          }

          if (body.action === "ADD_CHARGEBACK_NOTE") {
            const exceptionId = body.paymentId;
            const noteObj = {
              note: body.note,
              authorUid: user.uid,
              createdAt: new Date().toISOString(),
            };

            const doc = await fs.getDoc(`reconciliationExceptions/${exceptionId}`);
            const notes = Array.isArray(doc?.["chargebackNotes"]) ? doc["chargebackNotes"] : [];
            notes.push(noteObj);

            await fs.setDoc(
              `reconciliationExceptions/${exceptionId}`,
              {
                chargebackNotes: notes,
                updatedAt: new Date().toISOString(),
              },
              { merge: true },
            );

            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "finance.add_chargeback_note",
              targetType: "reconciliation_exception",
              targetId: exceptionId,
              reason: body.reason,
              after: { note: body.note },
            });

            return Response.json({ success: true, note: noteObj });
          }

          if (body.action === "ISSUE_REFUND") {
            const paymentId = body.paymentId;
            const paymentDoc = await fs.getDoc(`payments/${paymentId}`);

            await fs.setDoc(
              `payments/${paymentId}`,
              {
                reversed: true,
                refundedAt: new Date().toISOString(),
                refundedBy: user.uid,
                refundAmountMinor: body.amountMinor,
                refundReason: body.reason,
              },
              { merge: true },
            );

            // Record reversal entry in ledger
            const ledgerId = `ref_${crypto.randomUUID()}`;
            await fs.setDoc(`ledger/${ledgerId}`, {
              uid: paymentDoc?.["uid"] || "unknown",
              description: `Owner refund: ${body.reason}`,
              amountMinor: -body.amountMinor,
              kind: "refund",
              currency: "NGN",
              createdAt: new Date().toISOString(),
              reference: paymentId,
            });

            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "finance.issue_refund",
              targetType: "payment",
              targetId: paymentId,
              reason: body.reason,
              after: { amountMinor: body.amountMinor, paymentId },
            });

            return Response.json({ success: true, paymentId, refundAmountMinor: body.amountMinor });
          }

          if (body.action === "RESOLVE_EXCEPTION") {
            const excId = body.exceptionId;
            await fs.setDoc(
              `reconciliationExceptions/${excId}`,
              {
                status: "RESOLVED",
                resolvedAt: new Date().toISOString(),
                resolvedBy: user.uid,
                resolutionNote: body.resolution,
              },
              { merge: true },
            );

            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "finance.resolve_exception",
              targetType: "reconciliation_exception",
              targetId: excId,
              reason: body.reason,
              after: { resolution: body.resolution },
            });

            return Response.json({ success: true, exceptionId: excId });
          }

          if (body.action === "DISMISS_ANOMALY") {
            const anomalyId = body.anomalyId;
            await fs.setDoc(
              `financeAnomalies/${anomalyId}`,
              {
                status: "DISMISSED",
                dismissedBy: user.uid,
                dismissedReason: body.reason,
                dismissedAt: new Date().toISOString(),
              },
              { merge: true },
            );

            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "finance.dismiss_anomaly",
              targetType: "finance_anomaly",
              targetId: anomalyId,
              reason: body.reason,
            });

            return Response.json({ success: true, anomalyId });
          }

          throw new ApiError(400, "INVALID_ACTION", "Unknown finance action.");
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
