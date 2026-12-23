import { getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

export type BlockKind =
  "content_comment" | "producer_comment" | "live_chat" | "party_chat" | "producer";

export interface BlockedAccount {
  blockId: string;
  label: string;
  isProducer: boolean;
  createdAt: string | null;
}

async function call(method: string, body?: unknown): Promise<Record<string, unknown>> {
  const token = await restoreWebSession();
  if (!token) throw new Error("Sign in to block people.");
  const response = await fetch("/api/public/v1/user/blocks", {
    method,
    headers: {
      ...(await getWebAuthHeaders(token)),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : null,
    cache: "no-store",
  });
  const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(String(result["message"] ?? "That didn't work. Try again."));
  }
  return result;
}

/** Blocks the author of a comment, chat message or a producer. Applies on web and Android. */
export async function blockAuthor(
  kind: BlockKind,
  id: string,
  contextId?: string | undefined,
): Promise<string> {
  const result = await call("POST", { kind, id, contextId });
  return String(result["message"] ?? "Blocked.");
}

export async function listBlockedAccounts(): Promise<BlockedAccount[]> {
  const result = await call("GET");
  return Array.isArray(result["blocks"]) ? (result["blocks"] as BlockedAccount[]) : [];
}

export async function unblockAccount(blockId: string): Promise<void> {
  await call("DELETE", { blockId });
}

export function confirmBlock(name: string): boolean {
  if (typeof window === "undefined") return false;
  return window.confirm(
    `Block ${name}?\n\nYou won't see their comments or chat messages anywhere on BQ SQWAD TV — website and app. They won't be told. You can unblock them in Settings.`,
  );
}
