import { ApiError, type Firestore } from "./firebase-admin";
import { createInAppNotification, sendPushNotificationToUser } from "./notifications";

/** Wording viewers and the producer see when a title goes live. Never mentions review. */
export function titleLiveMessage(title: string): { title: string; body: string } {
  const name = title.trim() || "Your movie";
  return {
    title: `${name} is live`,
    body: "This movie is live. You can now watch this movie.",
  };
}

function posterOf(asset: Record<string, unknown> | null | undefined): string | undefined {
  for (const key of ["posterUrl", "thumbnailUrl", "backdropUrl"]) {
    const value = asset?.[key];
    if (typeof value === "string" && /^https:\/\//.test(value)) return value;
  }
  return undefined;
}

/**
 * Tells everyone who saved this title to their watch list (and its producer) that it is live,
 * with the poster in the notification. Each person is told once per title, however many
 * times the title is published again.
 */
export async function notifyTitleLive(
  fs: Firestore,
  assetId: string,
  asset: Record<string, unknown> | null | undefined,
  options: { producerUid?: string | undefined; maxRecipients?: number } = {},
): Promise<number> {
  if (!assetId || !asset) return 0;
  const name = String(asset["title"] || "");
  const message = titleLiveMessage(name);
  const deepLink = "/content/" + encodeURIComponent(assetId);
  const imageUrl = posterOf(asset);
  const saved = await fs
    .query("watchlist", {
      filters: [{ field: "titleId", op: "EQUAL", value: assetId }],
      limit: options.maxRecipients ?? 500,
    })
    .catch(() => [] as Array<Record<string, unknown>>);
  const recipients = new Set<string>();
  for (const row of saved) {
    const uid = String(row["uid"] || "");
    if (uid) recipients.add(uid);
  }
  if (options.producerUid) recipients.add(options.producerUid);

  let sent = 0;
  await Promise.allSettled(
    [...recipients].map(async (uid) => {
      const markerPath = `contentAssets/${assetId}/liveNotifications/${uid}`;
      try {
        await fs.setDoc(
          markerPath,
          { uid, createdAt: new Date().toISOString() },
          { mustNotExist: true },
        );
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) return;
        throw error;
      }
      await createInAppNotification(fs, uid, { ...message, deepLink, type: "title_live" });
      await sendPushNotificationToUser(fs, uid, {
        notificationId: "title_live_" + assetId,
        ...message,
        deepLink,
        imageUrl,
      }).catch(() => undefined);
      sent += 1;
    }),
  );
  return sent;
}
