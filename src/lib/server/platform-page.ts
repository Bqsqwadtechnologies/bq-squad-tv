// The verified "BQ SQWAD TV" page. Everything uploaded from the Zillionaire console lives in the
// platform media library channel and is shown on this page. The Zillionaire is not a producer.
import type { Firestore } from "./firebase-admin";
import { isTitleVisibleToViewers } from "./published-titles";

type Doc = Record<string, unknown> & { __id?: string };

export const PLATFORM_PAGE_UID = "platform";
export const PLATFORM_PAGE_SLUG = "bq-sqwad-tv";
export const PLATFORM_PAGE_NAME = "BQ SQWAD TV";
export const PLATFORM_LIBRARY_CHANNEL_ID = "bq_sqwad_library";

const PLATFORM_ALIASES = new Set([
  PLATFORM_PAGE_SLUG,
  PLATFORM_PAGE_UID,
  "bqsqwadtv",
  "bq_sqwad_tv",
]);

export function isPlatformPageSlug(value: string): boolean {
  return PLATFORM_ALIASES.has(value.trim().toLowerCase());
}

/** A title uploaded from the Zillionaire console (platform library), not by a producer. */
export function isPlatformTitle(asset: Doc | null | undefined): boolean {
  if (!asset) return false;
  return asset["channelId"] === PLATFORM_LIBRARY_CHANNEL_ID || asset["platformOwned"] === true;
}

const PAGE_FIELDS = {
  uid: PLATFORM_PAGE_UID,
  slug: PLATFORM_PAGE_SLUG,
  displayName: PLATFORM_PAGE_NAME,
  name: PLATFORM_PAGE_NAME,
  isPlatformPage: true,
  verificationStatus: "APPROVED",
  publicVerificationStatus: "ACTIVE",
  publicVerificationUntil: "2999-12-31T00:00:00.000Z",
};

/** Creates (once) and returns the verified platform page document. */
export async function ensurePlatformPage(fs: Firestore): Promise<Doc> {
  const path = "producers/" + PLATFORM_PAGE_UID;
  const existing = await fs.getDoc(path);
  if (existing) {
    const needsRepair = (Object.keys(PAGE_FIELDS) as Array<keyof typeof PAGE_FIELDS>).some(
      (key) => key !== "displayName" && key !== "name" && existing[key] !== PAGE_FIELDS[key],
    );
    if (needsRepair) {
      const repair = {
        ...PAGE_FIELDS,
        displayName: existing["displayName"] || PAGE_FIELDS.displayName,
        name: existing["name"] || PAGE_FIELDS.name,
      };
      await fs.patchDoc(path, { ...repair, updatedAt: new Date().toISOString() }).catch(() => {});
      return { ...existing, ...repair };
    }
    return existing;
  }
  const now = new Date().toISOString();
  const doc = {
    ...PAGE_FIELDS,
    bio: "Official BQ SQWAD TV page. Movies, series and videos published by BQ SQWAD TV.",
    followerCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await fs.setDoc(path, doc, { mustNotExist: true });
  } catch {
    const raced = await fs.getDoc(path);
    if (raced) return raced;
  }
  await fs
    .setDoc("producerSlugs/" + PLATFORM_PAGE_SLUG, { uid: PLATFORM_PAGE_UID })
    .catch(() => {});
  return doc;
}

/**
 * Live titles shown on a page: the platform page lists the platform library; a producer's page
 * lists the producer's own approved titles (never platform library uploads).
 */
export async function listPageTitles(fs: Firestore, uid: string, limit = 200): Promise<Doc[]> {
  let rows: Doc[];
  if (uid === PLATFORM_PAGE_UID) {
    rows = (await fs.query("contentAssets", {
      filters: [{ field: "channelId", op: "EQUAL", value: PLATFORM_LIBRARY_CHANNEL_ID }],
      limit: 500,
    })) as Doc[];
  } else {
    const [byOwner, byProducer] = await Promise.all([
      fs.query("contentAssets", {
        filters: [{ field: "ownerUid", op: "EQUAL", value: uid }],
        limit: 500,
      }),
      fs
        .query("contentAssets", {
          filters: [{ field: "producerUid", op: "EQUAL", value: uid }],
          limit: 500,
        })
        .catch(() => []),
    ]);
    const seen = new Set<string>();
    rows = ([...byOwner, ...byProducer] as Doc[]).filter((row) => {
      const id = String(row.__id ?? row["assetId"] ?? "");
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return !isPlatformTitle(row);
    });
  }
  return rows
    .filter((row) => isTitleVisibleToViewers(row))
    .sort((a, b) => String(b["publishedAt"] ?? "").localeCompare(String(a["publishedAt"] ?? "")))
    .slice(0, limit);
}

/** Hides the platform page from producer management lists and counts. */
export function isRealProducer(doc: Doc): boolean {
  return doc["isPlatformPage"] !== true && doc.__id !== PLATFORM_PAGE_UID;
}
