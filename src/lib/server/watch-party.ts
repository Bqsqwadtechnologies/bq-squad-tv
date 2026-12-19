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

/** Someone in the room paying for another viewer's stream. */
export interface PartySponsor {
  payerUid: string;
  payerName: string;
  since: string;
}

export function partySponsors(party: Record<string, unknown> | null): Record<string, PartySponsor> {
  const raw = party?.["sponsors"];
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, PartySponsor> = {};
  for (const [uid, value] of Object.entries(raw as Record<string, unknown>)) {
    const v = value as Record<string, unknown> | null;
    if (v && typeof v["payerUid"] === "string") {
      out[uid] = {
        payerUid: v["payerUid"],
        payerName: typeof v["payerName"] === "string" ? v["payerName"] : "Viewer",
        since: typeof v["since"] === "string" ? v["since"] : "",
      };
    }
  }
  return out;
}

/**
 * Whose wallet pays for this viewer's stream of the party title: the sponsor's while the
 * party is open and the sponsorship stands (even after the sponsor leaves), else the viewer's.
 */
export function partyPayerFor(party: Record<string, unknown> | null, viewerUid: string): string {
  if (!party || party["status"] !== "active") return viewerUid;
  return partySponsors(party)[viewerUid]?.payerUid ?? viewerUid;
}

/** The wallet a playback session charges. Older sessions have no payer and charge the viewer. */
export function sessionPayerUid(
  session: Record<string, unknown> | null,
  viewerUid: string,
): string {
  const payer = session?.["payerUid"];
  return typeof payer === "string" && payer ? payer : viewerUid;
}

/** Wallet money that is free to spend right now (balance minus what other streams hold). */
export function availableMinor(wallet: Record<string, unknown> | null): number {
  const balance = Number(wallet?.["balanceMinor"] ?? 0);
  const held = Number(wallet?.["heldBalanceMinor"] ?? 0);
  return Math.max(0, (Number.isFinite(balance) ? balance : 0) - (Number.isFinite(held) ? held : 0));
}

/** The sponsorships this payer has in the room, without them (their wallet ran out). */
export function withoutPayer(
  sponsors: Record<string, PartySponsor>,
  payerUid: string,
): Record<string, PartySponsor> {
  const out: Record<string, PartySponsor> = {};
  for (const [uid, entry] of Object.entries(sponsors)) {
    if (entry.payerUid !== payerUid) out[uid] = entry;
  }
  return out;
}

/**
 * Stops everything a payer pays for in this room, e.g. when their wallet is empty, so every
 * viewer they paid for falls back to their own wallet. Best effort: never blocks a stream.
 */
export async function dropPartyPayer(
  fs: {
    getDoc(path: string): Promise<Record<string, unknown> | null>;
    patchDoc(path: string, fields: Record<string, unknown>): Promise<void>;
  },
  partyId: string,
  payerUid: string,
): Promise<void> {
  const path = "watch_parties/" + partyId;
  const party = await fs.getDoc(path).catch(() => null);
  if (!party) return;
  const sponsors = partySponsors(party);
  const next = withoutPayer(sponsors, payerUid);
  if (Object.keys(next).length === Object.keys(sponsors).length) return;
  await fs
    .patchDoc(path, {
      sponsors: next,
      sponsorNotice: { payerUid, reason: "WALLET_EMPTY", at: new Date().toISOString() },
      updatedAt: new Date().toISOString(),
    })
    .catch(() => undefined);
}
