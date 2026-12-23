/**
 * Viewer-to-viewer blocking. A block is stored once on the server under the blocker's
 * account (`users/{uid}/blocks/{blockId}`), so blocking someone on the website also
 * applies in the Android app and the other way round.
 *
 * The blocked person's account id is never sent to the browser or app: a block is made
 * from something the viewer can see (a comment, a chat message or a producer page) and the
 * server looks up who wrote it. The list returns an opaque `blockId` and a display label.
 */
import { ApiError, type Firestore } from "./firebase-admin";
import { resolveProducerBySlugOrId } from "./producer-profile";
import { PLATFORM_PAGE_UID } from "./platform-page";

export const MAX_BLOCKS = 500;

export type BlockSource =
  "content_comment" | "producer_comment" | "live_chat" | "party_chat" | "producer";

export interface BlockTarget {
  kind: BlockSource;
  /** Comment or message id; producer slug for `producer`. */
  id: string;
  /** Producer slug, channel id or party id the comment/message belongs to. */
  contextId?: string | undefined;
}

const ID = /^[A-Za-z0-9_-]{1,120}$/;

export async function blockIdFor(blockedUid: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("bq-block:" + blockedUid),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

const cache = new Map<string, { at: number; uids: Set<string> }>();
const CACHE_MS = 15_000;

export function invalidateBlockCache(uid: string): void {
  cache.delete(uid);
}

/** Account ids this viewer has blocked. Empty for signed-out visitors. */
export async function getBlockedUids(
  fs: Firestore,
  uid: string | null | undefined,
): Promise<Set<string>> {
  if (!uid) return new Set();
  const hit = cache.get(uid);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.uids;
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = await fs.query(`users/${uid}/blocks`, { limit: MAX_BLOCKS });
  } catch {
    rows = [];
  }
  const uids = new Set(
    rows
      .map((r) => r["blockedUid"])
      .filter((v): v is string => typeof v === "string" && v.length > 0),
  );
  if (cache.size > 2000) cache.clear();
  cache.set(uid, { at: Date.now(), uids });
  return uids;
}

/** Drops items written by anyone the viewer blocked. */
export function withoutBlocked<T>(
  items: T[],
  blocked: Set<string>,
  authorOf: (item: T) => unknown,
): T[] {
  if (blocked.size === 0) return items;
  return items.filter((item) => {
    const author = authorOf(item);
    return !(typeof author === "string" && blocked.has(author));
  });
}

interface ResolvedTarget {
  uid: string;
  label: string;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export async function resolveBlockTarget(
  fs: Firestore,
  target: BlockTarget,
): Promise<ResolvedTarget> {
  if (!ID.test(target.id) || (target.contextId !== undefined && !ID.test(target.contextId))) {
    throw new ApiError(400, "BLOCK_TARGET_INVALID", "That person could not be found.");
  }
  const notFound = () =>
    new ApiError(404, "BLOCK_TARGET_NOT_FOUND", "That person could not be found.");
  switch (target.kind) {
    case "content_comment": {
      const doc = await fs.getDoc(`contentComments/${target.id}`);
      const uid = str(doc?.["authorUid"]);
      if (!uid) throw notFound();
      return {
        uid,
        label: str(doc?.["viewerNumber"]) ? `Viewer ${str(doc?.["viewerNumber"])}` : "Viewer",
      };
    }
    case "producer_comment": {
      if (!target.contextId) throw notFound();
      const { uid: producerUid } = await resolveProducerBySlugOrId(fs, target.contextId);
      const doc = await fs.getDoc(`producers/${producerUid}/comments/${target.id}`);
      const uid = str(doc?.["authorUid"]);
      if (!uid) throw notFound();
      return { uid, label: str(doc?.["authorName"]) || "Community Viewer" };
    }
    case "live_chat": {
      if (!target.contextId) throw notFound();
      const doc = await fs.getDoc(`channels/${target.contextId}/liveChat/${target.id}`);
      const uid = str(doc?.["authorUid"]);
      if (!uid) throw notFound();
      return { uid, label: str(doc?.["authorLabel"]) || "Viewer" };
    }
    case "party_chat": {
      if (!target.contextId) throw notFound();
      const doc = await fs.getDoc(`watch_parties/${target.contextId}/chat/${target.id}`);
      const uid = str(doc?.["senderUid"]);
      if (!uid) throw notFound();
      return { uid, label: str(doc?.["senderName"]) || str(doc?.["displayName"]) || "Party guest" };
    }
    case "producer": {
      const { uid, producerDoc } = await resolveProducerBySlugOrId(fs, target.id);
      if (!uid || uid === PLATFORM_PAGE_UID) {
        throw new ApiError(400, "BLOCK_NOT_ALLOWED", "This page can't be blocked.");
      }
      const name =
        str(producerDoc?.["displayName"]) ||
        str(producerDoc?.["brandName"]) ||
        str(producerDoc?.["name"]) ||
        str(producerDoc?.["companyName"]);
      return { uid, label: name ? `${name} (producer)` : "Producer" };
    }
  }
}

export async function blockUser(
  fs: Firestore,
  blockerUid: string,
  target: BlockTarget,
): Promise<{ blockId: string; label: string }> {
  const resolved = await resolveBlockTarget(fs, target);
  if (resolved.uid === blockerUid) {
    throw new ApiError(400, "BLOCK_SELF", "You can't block yourself.");
  }
  const existing = await getBlockedUids(fs, blockerUid);
  if (!existing.has(resolved.uid) && existing.size >= MAX_BLOCKS) {
    throw new ApiError(400, "BLOCK_LIMIT", `You can block up to ${MAX_BLOCKS} accounts.`);
  }
  const blockId = await blockIdFor(resolved.uid);
  await fs.setDoc(`users/${blockerUid}/blocks/${blockId}`, {
    blockedUid: resolved.uid,
    label: resolved.label,
    source: target.kind,
    isProducer: target.kind === "producer",
    createdAt: new Date().toISOString(),
  });
  invalidateBlockCache(blockerUid);
  return { blockId, label: resolved.label };
}

export async function unblockUser(
  fs: Firestore,
  blockerUid: string,
  blockId: string,
): Promise<void> {
  if (!/^[a-f0-9]{32}$/.test(blockId)) {
    throw new ApiError(400, "BLOCK_ID_INVALID", "That block could not be found.");
  }
  await fs.deleteDoc(`users/${blockerUid}/blocks/${blockId}`);
  invalidateBlockCache(blockerUid);
}

export async function listBlocks(
  fs: Firestore,
  blockerUid: string,
): Promise<
  Array<{ blockId: string; label: string; isProducer: boolean; createdAt: string | null }>
> {
  const rows = await fs.query(`users/${blockerUid}/blocks`, { limit: MAX_BLOCKS });
  return rows
    .map((r) => ({
      blockId: String(r.__id),
      label: str(r["label"]) || "Blocked account",
      isProducer: r["isProducer"] === true,
      createdAt: str(r["createdAt"]) || null,
    }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
