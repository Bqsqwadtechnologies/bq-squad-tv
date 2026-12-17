import { encodeFields, type Firestore } from "./firebase-admin";

type AssetDoc = Record<string, unknown> & { __id?: string };

/** Public counters shown on every title card before the viewer presses play. */
export type TitleStats = {
  viewsCount: number;
  likesCount: number;
  averageStars: number;
  ratingCount: number;
};

function safeCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function titleStatsFromAsset(asset: AssetDoc): TitleStats {
  const stars = typeof asset["averageStars"] === "number" ? (asset["averageStars"] as number) : 0;
  return {
    viewsCount: safeCount(asset["viewsCount"]),
    likesCount: safeCount(asset["likesCount"]),
    averageStars: Number.isFinite(stars) ? Math.max(0, Math.min(5, stars)) : 0,
    ratingCount: safeCount(asset["ratingCount"]),
  };
}

// Titles whose like count was already copied from the older reactions summary in this process.
const backfilled = new Set<string>();

/**
 * Older likes live only in `reactions_summary/video_<id>`. For titles that have no
 * `likesCount` yet, read that summary once, use it for this response and copy it onto the
 * title so later card loads read it directly. Best effort: a failure never breaks the catalog.
 */
export async function ensureLikeCounts(
  readFs: Pick<Firestore, "getDoc">,
  writeFs: Pick<Firestore, "commit" | "docName">,
  assets: AssetDoc[],
): Promise<void> {
  const missing = assets.filter(
    (asset) =>
      typeof asset.__id === "string" &&
      /^[A-Za-z0-9_-]{1,100}$/.test(asset.__id) &&
      typeof asset["likesCount"] !== "number",
  );
  await Promise.all(
    missing.slice(0, 200).map(async (asset) => {
      const id = asset.__id as string;
      try {
        const summary = await readFs.getDoc("reactions_summary/video_" + id);
        const likes = safeCount(summary?.["likeCount"]);
        asset["likesCount"] = likes;
        if (backfilled.has(id)) return;
        backfilled.add(id);
        await writeFs.commit([
          {
            update: {
              name: writeFs.docName("contentAssets/" + id),
              fields: encodeFields({ likesCount: likes }),
            },
            updateMask: { fieldPaths: ["likesCount"] },
            currentDocument: { exists: true },
          },
        ]);
      } catch {
        // Leave the card at zero likes for now; the next load tries again.
      }
    }),
  );
}
