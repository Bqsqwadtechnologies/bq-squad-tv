import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route as viewerRoute } from "@/routes/api/public/v1/channels/$channelId.chat";
import { Route as ownerRoute } from "@/routes/api/public/v1/zillionaire/live-chat/index";
import { Firestore } from "@/lib/server/firebase-admin";
import * as api from "@/lib/server/api";
import * as roles from "@/lib/server/roles";
import * as audit from "@/lib/server/audit";

function memoryDb() {
  const data: Record<string, Record<string, unknown>> = {};
  const fs = {
    getDoc: vi.fn(async (p: string) => (data[p] ? { ...data[p] } : null)),
    setDoc: vi.fn(async (p: string, v: Record<string, unknown>) => {
      data[p] = { ...v };
    }),
    patchDoc: vi.fn(async (p: string, v: Record<string, unknown>) => {
      data[p] = { ...(data[p] || {}), ...v };
    }),
    query: vi.fn(async (c: string, o: any = {}) =>
      Object.entries(data)
        .filter(([p]) => p.startsWith(c + "/"))
        .map(([p, v]): Record<string, unknown> => ({ __id: p.split("/").at(-1), ...v }))
        .filter((x) => !o.filters || o.filters.every((f: any) => x[f.field] === f.value))
        .sort((a, b) => String(b["createdAt"] || "").localeCompare(String(a["createdAt"] || "")))
        .slice(0, o.limit || 100),
    ),
    transact: vi.fn(async () => ({ result: {}, writes: [] })),
    docName: (p: string) => p,
  };
  return { fs, data };
}
const event = (method: string, body?: unknown, channelId = "live-1") => ({
  request: new Request(`https://example.test/api/public/v1/channels/${channelId}/chat`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }),
  params: { channelId },
});
describe("Live chat", () => {
  let db: any;
  beforeEach(() => {
    db = memoryDb();
    vi.spyOn(Firestore, "create").mockResolvedValue(db.fs as any);
    vi.spyOn(api, "requireUser").mockResolvedValue({ uid: "viewer-1" } as any);
    vi.spyOn(api, "getUserProfile").mockResolvedValue({ adultEligible: true } as any);
    vi.spyOn(api, "requireAdultForContent").mockImplementation(() => {});
    vi.spyOn(roles, "requireZillionaireModule").mockResolvedValue(true as any);
    vi.spyOn(audit, "writeAuditLog").mockResolvedValue("audit" as any);
    db.data["channels/live-1"] = {
      published: true,
      liveChatSettings: { enabled: true, slowModeSeconds: 0, blockLinks: true },
    };
    db.data["users/viewer-1"] = { userNumber: "12345678" };
  });
  afterEach(() => vi.restoreAllMocks());
  it("stores a message without exposing contact details", async () => {
    const res = await (viewerRoute as any).options.server.handlers.POST(
      event("POST", { action: "SEND", body: "Hello live" }),
    );
    expect(res.status).toBe(201);
    const saved = Object.values(db.data).find((x: any) => x.body === "Hello live") as any;
    expect(saved.authorLabel).toBe("Viewer 12345678");
    expect(saved).not.toHaveProperty("email");
    expect(saved).not.toHaveProperty("phone");
  });
  it("rejects links when channel blocking is enabled", async () => {
    const res = await (viewerRoute as any).options.server.handlers.POST(
      event("POST", { action: "SEND", body: "https://example.com" }),
    );
    expect(res.status).toBe(400);
  });
  it("keeps child profiles out of chat", async () => {
    db.data["users/viewer-1"].childMode = true;
    const res = await (viewerRoute as any).options.server.handlers.GET(event("GET"));
    expect((await res.json()).enabled).toBe(false);
  });
  it("writes an audit event for owner chat settings", async () => {
    const reason = "Enabling moderated live chat";
    const req = new Request("https://example.test/api/public/v1/zillionaire/live-chat/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "SETTINGS",
        channelId: "live-1",
        enabled: true,
        slowModeSeconds: 15,
        subscriberOnly: false,
        blockLinks: true,
        reason,
      }),
    });
    const res = await (ownerRoute as any).options.server.handlers.POST({ request: req });
    expect(res.status).toBe(200);
    expect(audit.writeAuditLog).toHaveBeenCalled();
  });
  test("owner timeout is channel-scoped, expires, and is audited", async () => {
    const reason = "Apply temporary timeout";
    const req = new Request("https://example.test/api/public/v1/zillionaire/live-chat/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "TIMEOUT",
        channelId: "live-1",
        uid: "viewer-2",
        minutes: 10,
        reason,
      }),
    });
    const res = await (ownerRoute as any).options.server.handlers.POST({ request: req });
    expect(res.status).toBe(200);
    const mute = db.data["channels/live-1/liveChatMutes/viewer-2"];
    expect(Date.parse(mute.expiresAt)).toBeGreaterThan(Date.now());
    expect(mute.reason).toBe(reason);
    expect(audit.writeAuditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "live_chat.timeout", targetId: "viewer-2" }),
    );
  });
});
