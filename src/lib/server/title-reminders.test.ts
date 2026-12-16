import { describe, expect, it } from "vitest";
import { normaliseRemindAt, reminderMessage, reminderQueueId } from "./title-reminders";

describe("title reminders", () => {
  const now = new Date("2026-12-16T00:00:00.000Z");

  it("accepts a time at least a minute away", () => {
    expect(normaliseRemindAt("2026-12-16T01:00:00Z", now)).toBe("2026-12-16T01:00:00.000Z");
  });

  it("rejects past, too-soon, too-far and invalid times", () => {
    expect(() => normaliseRemindAt("2026-12-15T23:00:00Z", now)).toThrow();
    expect(() => normaliseRemindAt("2026-12-16T00:00:30Z", now)).toThrow();
    expect(() => normaliseRemindAt("2028-12-16T00:00:00Z", now)).toThrow();
    expect(() => normaliseRemindAt("not a date", now)).toThrow();
  });

  it("builds safe queue ids and friendly messages", () => {
    expect(reminderQueueId("u1", "title", "abc/def")).toBe("u1_title_abc-def");
    expect(reminderMessage({ kind: "title", title: "Aso Rock" }).body).toContain("Aso Rock");
    expect(reminderMessage({ kind: "programme", title: "News" }).title).toContain("Starting soon");
  });
});
