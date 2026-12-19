import { describe, expect, it } from "vitest";
import { partyPayerFor, sessionPayerUid } from "@/lib/server/watch-party";

describe("watch party sponsor billing", () => {
  const party = {
    status: "active",
    sponsors: { guest_1: { payerUid: "payer_9", payerName: "Ada", since: "2026-12-19" } },
  };

  it("charges the sponsor for a sponsored viewer while the party is open", () => {
    expect(partyPayerFor(party, "guest_1")).toBe("payer_9");
  });

  it("charges viewers themselves when nobody pays for them", () => {
    expect(partyPayerFor(party, "guest_2")).toBe("guest_2");
    expect(partyPayerFor(null, "guest_1")).toBe("guest_1");
  });

  it("stops charging the sponsor once the party ends", () => {
    expect(partyPayerFor({ ...party, status: "ended" }, "guest_1")).toBe("guest_1");
  });

  it("older sessions without a payer charge the viewer", () => {
    expect(sessionPayerUid({ uid: "guest_1" }, "guest_1")).toBe("guest_1");
    expect(sessionPayerUid({ payerUid: "payer_9" }, "guest_1")).toBe("payer_9");
  });
});
