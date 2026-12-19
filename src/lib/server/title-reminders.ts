import { ApiError, type Firestore, encodeFields, type FirestoreWrite } from "./firebase-admin";
import {
  createInAppNotification,
  notificationDeliveryStatus,
  sendPushNotificationToUser,
} from "./notifications";
import { maybeSendTrendingDigest } from "./trending-digest";

/**
 * "Remind Me" for saved titles.
 *
 * A reminder lives in two places:
 * - users/{uid}/titleReminders/{titleId}: what the viewer sees (scheduled, sent, cancelled).
 * - reminderQueue/{uid}_{kind}_{id}: one row per reminder still waiting to be sent. Rows are
 *   deleted the moment they are claimed for sending, so the queue only ever holds pending work
 *   and can be read with a single-field "dueAt <= now" query (no composite index needed).
 *
 * Due reminders are sent by `deliverDueReminders`, which runs from the scheduled hook and,
 * at most once a minute, whenever a signed-in viewer opens their notifications.
 */

export const REMINDER_QUEUE = "reminderQueue";
const SWEEP_LOCK_PATH = "config/reminderSweep";
const SWEEP_INTERVAL_MS = 60_000;
const MIN_LEAD_MS = 60_000;
const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

export type ReminderKind = "title" | "programme";

export type ScheduleTitleReminderInput = {
  titleId: string;
  titleName: string;
  posterUrl?: string | null;
  remindAt: string;
};

export function titleReminderPath(uid: string, titleId: string): string {
  return `users/${uid}/titleReminders/${titleId}`;
}

export function reminderQueueId(uid: string, kind: ReminderKind, id: string): string {
  return `${uid}_${kind}_${id}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 400);
}

/** Validates the requested time: at least a minute away and no more than a year ahead. */
export function normaliseRemindAt(remindAt: string, now = new Date()): string {
  const at = new Date(remindAt);
  if (Number.isNaN(at.getTime())) {
    throw new ApiError(400, "REMINDER_TIME_INVALID", "Choose a valid reminder time.");
  }
  if (at.getTime() < now.getTime() + MIN_LEAD_MS) {
    throw new ApiError(400, "REMINDER_TIME_PAST", "Choose a reminder time at least a minute away.");
  }
  if (at.getTime() > now.getTime() + MAX_AHEAD_MS) {
    throw new ApiError(400, "REMINDER_TIME_TOO_FAR", "Reminders can be set up to a year ahead.");
  }
  return at.toISOString();
}

export async function scheduleTitleReminder(
  fs: Firestore,
  uid: string,
  input: ScheduleTitleReminderInput,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const remindAt = normaliseRemindAt(input.remindAt, now);
  const createdAt = now.toISOString();
  const queueId = reminderQueueId(uid, "title", input.titleId);
  const reminder = {
    titleId: input.titleId,
    titleName: input.titleName,
    posterUrl: input.posterUrl ?? null,
    remindAt,
    status: "scheduled",
    deliveryStatus: null,
    sentAt: null,
    createdAt,
    updatedAt: createdAt,
  };
  const writes: FirestoreWrite[] = [
    {
      update: {
        name: fs.docName(titleReminderPath(uid, input.titleId)),
        fields: encodeFields(reminder),
      },
    },
    {
      update: {
        name: fs.docName(`${REMINDER_QUEUE}/${queueId}`),
        fields: encodeFields({
          uid,
          kind: "title",
          targetId: input.titleId,
          title: input.titleName,
          dueAt: remindAt,
          deepLink: `/content/${input.titleId}`,
          createdAt,
        }),
      },
    },
    // A reminder is for a saved title, so save it to the watchlist too.
    {
      update: {
        name: fs.docName(`watchlist/${uid}_${input.titleId}`),
        fields: encodeFields({
          uid,
          titleId: input.titleId,
          titleName: input.titleName,
          posterUrl: input.posterUrl ?? null,
          addedAt: createdAt,
        }),
      },
      updateMask: { fieldPaths: ["uid", "titleId", "titleName", "posterUrl"] },
    },
  ];
  await fs.commit(writes);
  return { id: input.titleId, ...reminder };
}

export async function cancelTitleReminder(
  fs: Firestore,
  uid: string,
  titleId: string,
): Promise<void> {
  const existing = await fs.getDoc(titleReminderPath(uid, titleId));
  const writes: FirestoreWrite[] = [
    { delete: fs.docName(`${REMINDER_QUEUE}/${reminderQueueId(uid, "title", titleId)}`) },
  ];
  if (existing) {
    writes.push({
      update: {
        name: fs.docName(titleReminderPath(uid, titleId)),
        fields: encodeFields({ status: "cancelled", updatedAt: new Date().toISOString() }),
      },
      updateMask: { fieldPaths: ["status", "updatedAt"] },
    });
  }
  await fs.commit(writes);
}

export async function listTitleReminders(
  fs: Firestore,
  uid: string,
): Promise<Array<Record<string, unknown>>> {
  const rows = await fs.query(`users/${uid}/titleReminders`, { limit: 200 });
  return rows
    .map((row): Record<string, unknown> => ({ ...row, id: row.__id }))
    .sort((a, b) => String(a["remindAt"] ?? "").localeCompare(String(b["remindAt"] ?? "")));
}

/** Queues a live-TV programme reminder ten minutes before it starts (or now if sooner). */
export async function queueProgrammeReminder(
  fs: Firestore,
  uid: string,
  input: { programId: string; channelId: string; title: string; startTime: string },
  now = new Date(),
): Promise<void> {
  const start = new Date(input.startTime).getTime();
  if (Number.isNaN(start) || start < now.getTime()) return;
  const dueAt = new Date(Math.max(start - 10 * 60_000, now.getTime() + MIN_LEAD_MS)).toISOString();
  await fs.setDoc(`${REMINDER_QUEUE}/${reminderQueueId(uid, "programme", input.programId)}`, {
    uid,
    kind: "programme",
    targetId: input.programId,
    title: input.title,
    dueAt,
    startTime: new Date(start).toISOString(),
    deepLink: `/channels/${input.channelId}`,
    createdAt: now.toISOString(),
  });
}

export function reminderMessage(row: Record<string, unknown>): { title: string; body: string } {
  const name = typeof row["title"] === "string" && row["title"] ? row["title"] : "your title";
  if (row["kind"] === "programme") {
    return {
      title: "Starting soon on BQ SQWAD TV",
      body: `${name} starts in about 10 minutes.`,
    };
  }
  return {
    title: "Time to watch",
    body: `Your reminder for ${name} is here. Tap to start watching.`,
  };
}

/**
 * Sends every reminder whose time has come. Each queue row is deleted inside a transaction
 * before it is sent, so two runs at once never send the same reminder twice.
 */
export async function deliverDueReminders(
  fs: Firestore,
  now = new Date(),
  limit = 25,
): Promise<{ checked: number; sent: number; failed: number }> {
  const due = await fs.query(REMINDER_QUEUE, {
    filters: [
      { field: "dueAt", op: "LESS_THAN", value: new Date(now.getTime() + 1).toISOString() },
    ],
    orderByField: "dueAt",
    limit,
  });
  let sent = 0;
  let failed = 0;
  for (const row of due) {
    const path = `${REMINDER_QUEUE}/${row.__id}`;
    let claimed: Record<string, unknown> | null = null;
    try {
      claimed = await fs.transact([path], ([doc]) => {
        if (!doc) return { result: null, writes: [] };
        return { result: doc, writes: [{ delete: fs.docName(path) }] };
      });
    } catch {
      continue; // Another run claimed it.
    }
    if (!claimed) continue;
    const uid = String(claimed["uid"] ?? "");
    if (!uid) continue;
    const message = reminderMessage(claimed);
    const deepLink =
      typeof claimed["deepLink"] === "string" ? claimed["deepLink"] : "/notifications";
    let deliveryStatus = "failed";
    let delivered = false;
    try {
      await createInAppNotification(fs, uid, { ...message, deepLink, type: "reminder" });
      const push = await sendPushNotificationToUser(fs, uid, {
        notificationId: row.__id,
        ...message,
        deepLink,
      }).catch(() => ({ sentCount: 0, failedCount: 1, deviceCount: 1 }));
      deliveryStatus = notificationDeliveryStatus(push);
      delivered = true;
      sent += 1;
    } catch {
      failed += 1;
    }
    if (claimed["kind"] === "title" && typeof claimed["targetId"] === "string") {
      await fs
        .patchDoc(titleReminderPath(uid, claimed["targetId"]), {
          status: delivered ? "sent" : "failed",
          deliveryStatus,
          sentAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        .catch(() => undefined);
    }
  }
  return { checked: due.length, sent, failed };
}

/**
 * Runs `deliverDueReminders` at most once a minute across all servers. Safe to call from busy
 * endpoints: it never throws and gives up after a few seconds.
 */
export async function maybeDeliverDueReminders(fs: Firestore, now = new Date()): Promise<void> {
  try {
    const run = await fs.transact([SWEEP_LOCK_PATH], ([lock]) => {
      const last = Date.parse(String(lock?.["lastRunAt"] ?? ""));
      if (Number.isFinite(last) && now.getTime() - last < SWEEP_INTERVAL_MS) {
        return { result: false, writes: [] };
      }
      return {
        result: true,
        writes: [
          {
            update: {
              name: fs.docName(SWEEP_LOCK_PATH),
              fields: encodeFields({ lastRunAt: now.toISOString() }),
            },
          },
        ],
      };
    });
    if (!run) return;
    await Promise.race([
      deliverDueReminders(fs, now, 15),
      new Promise((resolve) => setTimeout(resolve, 4_000)),
    ]);
  } catch {
    // Reminder sending must never break the request that triggered it.
  }
  // The 10-movie trending / new digest rides on the same sweep (it checks its own schedule).
  await maybeSendTrendingDigest(fs, now);
}
