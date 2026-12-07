import { afterEach, describe, expect, it, vi } from "vitest";
import * as accessModule from "@/lib/server/access";
import * as rateLimit from "@/lib/server/rate-limit";
import { createRoleIsolationStore } from "@/test/role-isolation-harness";
import { Route as DashboardRoute } from "@/routes/api/public/v1/provider/dashboard";

type Handler = (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>;
const handlers = (
  DashboardRoute as unknown as { options: { server: { handlers: Record<string, Handler> } } }
).options.server.handlers;

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("provider console API key rotation", () => {
  afterEach(() => vi.restoreAllMocks());

  it("issues a random key server-side, stores only its hash, and replaces the old key", async () => {
    const { store, fs } = createRoleIsolationStore();
    vi.spyOn(rateLimit, "enforceRateLimit").mockResolvedValue(undefined as never);
    vi.spyOn(accessModule, "requireApprovedProvider").mockResolvedValue({
      fs,
      providerId: "prov_1",
      user: { uid: "prov_user", email: "p@example.com" },
    } as never);
    const rotate = () =>
      handlers["POST"]!({
        request: new Request("https://bqsqwad.tv/api/public/v1/provider/dashboard", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "rotate_credentials" }),
        }),
        params: {},
      });

    const first = await rotate();
    expect(first.status).toBe(200);
    const one = await first.json();
    expect(one.apiKey).toMatch(/^bq_prv_live_[A-Za-z0-9_-]{40,}$/);
    const stored = store.get("providerCredentials/prov_1")!;
    expect(stored["keyHash"]).toBe(await sha256(one.apiKey));
    expect(JSON.stringify(stored)).not.toContain(one.apiKey);

    const two = await (await rotate()).json();
    expect(two.apiKey).not.toBe(one.apiKey);
    expect(store.get("providerCredentials/prov_1")!["keyHash"]).toBe(await sha256(two.apiKey));
  });

  it("rejects unknown actions", async () => {
    const { fs } = createRoleIsolationStore();
    vi.spyOn(accessModule, "requireApprovedProvider").mockResolvedValue({
      fs,
      providerId: "prov_1",
      user: { uid: "prov_user", email: "p@example.com" },
    } as never);
    const res = await handlers["POST"]!({
      request: new Request("https://bqsqwad.tv/api/public/v1/provider/dashboard", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "add_stream" }),
      }),
      params: {},
    });
    expect(res.status).toBe(400);
  });
});
