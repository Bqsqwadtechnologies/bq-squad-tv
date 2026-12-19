import type { Firestore } from "./firebase-admin";
import { createInAppNotification, sendPushNotificationToUser } from "./notifications";

type LegalAudience = "public" | "producer" | "provider";

function audienceForSlug(slug: string): LegalAudience {
  if (slug === "producer-terms" || slug === "producer-policy") return "producer";
  if (slug === "provider-terms") return "provider";
  return "public";
}

/** Deliver a deduplicated in-app and push notice for one published legal version. */
export async function notifyLegalUpdateToUser(
  fs: Firestore,
  uid: string,
  input: { slug: string; title: string; version: number; changeSummary?: string },
): Promise<boolean> {
  if (!uid) return false;
  const marker = "legalUpdateNotifications/" + uid + "_" + input.slug + "_v" + input.version;
  try {
    await fs.setDoc(
      marker,
      { uid, slug: input.slug, version: input.version, createdAt: new Date().toISOString() },
      { mustNotExist: true },
    );
  } catch {
    return false;
  }
  const title = "BQ SQWAD TV legal update";
  const body = input.changeSummary?.trim()
    ? input.changeSummary.trim()
    : input.title + " has been updated. Read the latest version when convenient.";
  const deepLink = "/legal/" + encodeURIComponent(input.slug);
  await createInAppNotification(fs, uid, { title, body, deepLink, type: "legal_update" });
  await sendPushNotificationToUser(fs, uid, {
    notificationId: "legal_update_" + input.slug + "_v" + input.version,
    title,
    body,
    deepLink,
  }).catch(() => undefined);
  return true;
}

/** Notify only the accounts affected by a newly published legal page. */
export async function notifyLegalPagePublished(
  fs: Firestore,
  input: { slug: string; title: string; version: number; changeSummary?: string },
): Promise<number> {
  const audience = audienceForSlug(input.slug);
  const users = await fs.query("users", { limit: 1000 }).catch(() => []);
  const recipients = users.filter((user) => {
    if (user["isZillionaireOwner"] === true || user["isOwner"] === true) return false;
    const roles = Array.isArray(user["roles"]) ? user["roles"].map(String) : [];
    const role = String(user["role"] ?? "");
    if (audience === "producer") return roles.includes("producer") || role === "producer";
    if (audience === "provider") return roles.includes("provider") || role === "provider";
    return true;
  });
  let sent = 0;
  await Promise.allSettled(recipients.map(async (user) => {
    const uid = String(user.__id ?? user["uid"] ?? "");
    if (await notifyLegalUpdateToUser(fs, uid, input)) sent += 1;
  }));
  return sent;
}
