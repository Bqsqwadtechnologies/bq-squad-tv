import { ApiError, type Firestore } from "./firebase-admin";

/**
 * Usernames are assigned by BQ SQWAD TV, never typed by people. They are built from the
 * person's main name, kept unique through a reservation document per username, and
 * re-assigned automatically when that name changes.
 */

const MAX_BASE_LENGTH = 24;

/** Turns a display name into a username base: lowercase letters, numbers and single hyphens. */
export function usernameBaseFromName(name: string, fallback: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_BASE_LENGTH)
    .replace(/-+$/g, "");
  const base = cleaned.length >= 3 ? cleaned : (cleaned + "-" + fallback).replace(/^-+/, "");
  return base.slice(0, MAX_BASE_LENGTH).replace(/-+$/g, "") || fallback;
}

/** Candidate usernames in order: base, base-2, base-3, … */
export function usernameCandidate(base: string, attempt: number): string {
  return attempt === 0 ? base : base + "-" + (attempt + 1);
}

/**
 * Reserves the first free username for `uid` under `collection` (for example `usernames` or
 * `producerSlugs`) and releases the previous one. Returns the username now owned by `uid`.
 */
export async function assignSystemUsername(
  fs: Firestore,
  input: {
    uid: string;
    name: string;
    collection: "usernames" | "producerSlugs";
    kind: "viewer" | "producer";
    current?: string | null;
    fallback: string;
  },
): Promise<string> {
  const base = usernameBaseFromName(input.name, input.fallback);
  const current = input.current ?? null;
  for (let attempt = 0; attempt < 200; attempt++) {
    const candidate = usernameCandidate(base, attempt);
    if (candidate === current) {
      const mine = await fs.getDoc(input.collection + "/" + candidate);
      if (!mine || mine["uid"] === input.uid) return candidate;
      continue;
    }
    const path = input.collection + "/" + candidate;
    const existing = await fs.getDoc(path);
    if (existing && existing["uid"] !== input.uid) continue;
    if (!existing) {
      try {
        await fs.setDoc(
          path,
          { uid: input.uid, kind: input.kind, createdAt: new Date().toISOString() },
          { mustNotExist: true },
        );
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 409) throw error;
        const raced = await fs.getDoc(path);
        if (raced?.["uid"] !== input.uid) continue;
      }
    }
    if (current && current !== candidate) {
      const old = await fs.getDoc(input.collection + "/" + current).catch(() => null);
      if (old?.["uid"] === input.uid) {
        await fs.deleteDoc(input.collection + "/" + current).catch(() => undefined);
      }
    }
    return candidate;
  }
  throw new ApiError(
    503,
    "USERNAME_ALLOCATION_FAILED",
    "A username could not be assigned just now. Please try again.",
  );
}
