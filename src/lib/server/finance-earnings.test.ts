import { describe, expect, it } from "vitest";
import { summarizeEarnings } from "./finance-earnings";

describe("summarizeEarnings", () => {
  const rows = [
    {
      kind: "producer_earning",
      amountMinor: 500,
      currency: "NGN",
      createdAt: "2026-12-01T10:00:00Z",
      sessionId: "s1",
      channelId: "c1",
      idempotencyKey: "s1:1:producer",
    },
    {
      kind: "platform_earning",
      amountMinor: 500,
      currency: "NGN",
      createdAt: "2026-12-01T10:00:00Z",
      sessionId: "s1",
      channelId: "c1",
      idempotencyKey: "s1:1:platform",
    },
    {
      kind: "platform_earning",
      amountMinor: 500,
      currency: "NGN",
      createdAt: "2026-12-01T10:00:00Z",
      sessionId: "s1",
      channelId: "c1",
      idempotencyKey: "s1:1:platform",
    },
    {
      kind: "producer_earning",
      amountMinor: 300,
      currency: "USD",
      createdAt: "2026-12-02T10:00:00Z",
      sessionId: "s2",
    },
    {
      kind: "watch_charge",
      amountMinor: -1000,
      currency: "NGN",
      createdAt: "2026-12-01T10:00:00Z",
    },
    {
      kind: "platform_earning",
      amountMinor: 200,
      currency: "NGN",
      createdAt: "2026-11-01T10:00:00Z",
      sessionId: "s3",
    },
  ];

  it("uses the recorded split, ignores duplicates, other currencies and charges", () => {
    const s = summarizeEarnings(rows, { currency: "NGN", fromIso: "2026-11-15" });
    expect(s.grossMinor).toBe(1000);
    expect(s.producerMinor).toBe(500);
    expect(s.platformMinor).toBe(500);
    expect(s.sessionCount).toBe(1);
    expect(s.byChannel.get("c1")?.producerMinor).toBe(500);
    expect(s.byDay.get("2026-12-01")?.grossMinor).toBe(1000);
  });

  it("labels entries without a channel as unattributed", () => {
    const s = summarizeEarnings(rows, { currency: "NGN" });
    expect(s.byChannel.get("unattributed")?.platformMinor).toBe(200);
  });
});
