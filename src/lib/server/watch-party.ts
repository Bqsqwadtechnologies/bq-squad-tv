/** Shared rules for watch parties. */

/** What anyone holding the party link may see: no stream links, no email addresses. */
export function publicParty(party: Record<string, unknown>): Record<string, unknown> {
  const { streamUrl: _streamUrl, hostEmail, kickedUids: _kicked, ...rest } = party;
  const participants = Array.isArray(party["participants"]) ? party["participants"] : [];
  return {
    ...rest,
    hostName: displayName(hostEmail),
    participants: participants.map((entry) => {
      const p = entry as Record<string, unknown>;
      const { email, ...other } = p;
      return { ...other, name: typeof p["name"] === "string" ? p["name"] : displayName(email) };
    }),
  };
}

export function displayName(email: unknown): string {
  const text = typeof email === "string" ? email : "";
  return text.split("@")[0]?.slice(0, 40) || "Viewer";
}

/** The host always controls playback; others only when the host allowed them. */
export function canControlParty(party: Record<string, unknown>, uid: string): boolean {
  if (party["hostUid"] === uid) return true;
  if (party["everyoneControls"] === true) return true;
  return Array.isArray(party["controllerUids"]) && party["controllerUids"].includes(uid);
}
