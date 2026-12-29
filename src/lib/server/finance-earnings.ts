/**
 * Real revenue split from the viewing ledger. Every billed viewing minute writes a
 * `platform_earning` and (for producer titles) a `producer_earning` ledger entry; their
 * sum is what viewers actually spent watching. No percentage is assumed here.
 */
export type EarningRow = Record<string, unknown>;

export type EarningBucket = {
  grossMinor: number;
  producerMinor: number;
  platformMinor: number;
  txCount: number;
};

export type EarningsSummary = EarningBucket & {
  byDay: Map<string, EarningBucket & { date: string }>;
  byChannel: Map<string, EarningBucket & { channelId: string }>;
  /** Sessions counted (one billed session can write several ledger rows). */
  sessionCount: number;
};

function emptyBucket(): EarningBucket {
  return { grossMinor: 0, producerMinor: 0, platformMinor: 0, txCount: 0 };
}

export function summarizeEarnings(
  rows: readonly EarningRow[],
  options: { currency: string; fromIso?: string; toIso?: string },
): EarningsSummary {
  const summary: EarningsSummary = {
    ...emptyBucket(),
    byDay: new Map(),
    byChannel: new Map(),
    sessionCount: 0,
  };
  const sessions = new Set<string>();
  const seen = new Set<string>();
  for (const row of rows) {
    const kind = row["kind"];
    if (kind !== "producer_earning" && kind !== "platform_earning") continue;
    const currency = String(row["currency"] || "NGN").toUpperCase();
    if (currency !== options.currency.toUpperCase()) continue;
    const amount = row["amountMinor"];
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) continue;
    const createdAt = typeof row["createdAt"] === "string" ? row["createdAt"] : "";
    if (!createdAt) continue;
    if (options.fromIso && createdAt < options.fromIso) continue;
    if (options.toIso && createdAt >= options.toIso) continue;
    const key = typeof row["idempotencyKey"] === "string" ? row["idempotencyKey"] : null;
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const isProducer = kind === "producer_earning";
    const date = createdAt.slice(0, 10);
    const channelId =
      typeof row["channelId"] === "string" && row["channelId"] ? row["channelId"] : "unattributed";
    const day = summary.byDay.get(date) ?? { date, ...emptyBucket() };
    const channel = summary.byChannel.get(channelId) ?? { channelId, ...emptyBucket() };
    for (const bucket of [summary, day, channel] as EarningBucket[]) {
      bucket.grossMinor += amount;
      if (isProducer) bucket.producerMinor += amount;
      else bucket.platformMinor += amount;
      bucket.txCount += 1;
    }
    summary.byDay.set(date, day);
    summary.byChannel.set(channelId, channel);
    const sessionId = row["sessionId"];
    if (typeof sessionId === "string") sessions.add(sessionId);
  }
  summary.sessionCount = sessions.size;
  return summary;
}
