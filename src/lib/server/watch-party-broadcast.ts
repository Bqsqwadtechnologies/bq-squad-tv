// Instant Watch Party updates over Lovable Cloud Realtime Broadcast.
// The server only sends a tiny "something changed" ping on the public topic
// `party:{partyId}` — never party contents, chat text or call data. Viewers
// then fetch the real state from /api/public/v1/watch-parties/{partyId}, which
// keeps every existing permission check. Android keeps polling unchanged.

export type PartyBroadcastEvent = "changed" | "signal";

const NO_PING_ACTIONS = new Set(["signals", "ice_servers", "heartbeat"]);

export function shouldBroadcastPartyAction(action: unknown): boolean {
  return typeof action === "string" && !NO_PING_ACTIONS.has(action);
}

export async function broadcastPartyEvent(
  partyId: string,
  event: PartyBroadcastEvent,
  payload: Record<string, string> = {},
): Promise<boolean> {
  const url = process.env["SUPABASE_URL"]?.replace(/\/+$/, "");
  const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!url || !key || !/^[A-Za-z0-9_-]{1,100}$/.test(partyId)) return false;
  const headers: Record<string, string> = { "content-type": "application/json", apikey: key };
  if (!key.startsWith("sb_")) headers["authorization"] = `Bearer ${key}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(`${url}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        messages: [
          {
            topic: `party:${partyId}`,
            event,
            payload: { ...payload, at: new Date().toISOString() },
            private: false,
          },
        ],
      }),
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
