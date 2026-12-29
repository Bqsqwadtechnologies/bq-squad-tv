import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { createInAppNotification } from "@/lib/server/notifications";
import {
  announcementFromDoc,
  audienceUids,
  isLive,
  listAnnouncements,
} from "@/lib/server/announcements";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const link = z
  .string()
  .trim()
  .max(500)
  .refine(
    (v) => v === "" || v.startsWith("/") || /^https:\/\//.test(v),
    "Use a /page or https:// link",
  )
  .default("");

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    id: z.string().regex(ID).optional(),
    title: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(600),
    targetAudience: z.enum(["all", "viewers", "producers", "providers"]),
    bannerType: z.enum(["info", "warning", "promotion"]),
    active: z.boolean(),
    ctaText: z.string().trim().max(40).default(""),
    ctaLink: link,
    startDate: z.string().datetime(),
    endDate: z.string().datetime().nullable().default(null),
  }),
  z.object({ action: z.literal("toggle"), id: z.string().regex(ID), active: z.boolean() }),
  z.object({ action: z.literal("delete"), id: z.string().regex(ID) }),
  z.object({ action: z.literal("notify"), id: z.string().regex(ID) }),
]);

/**
 * Zillionaire → Announcements. Saved banners show on the website for their audience between
 * their start and end dates; "notify" also puts the message in each audience member's
 * notifications inbox (once per announcement).
 */
export const Route = createFileRoute("/api/public/v1/zillionaire/announcements")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "notifications");
          const items = await listAnnouncements(fs);
          return Response.json(
            { announcements: items.map((a) => ({ ...a, live: isLive(a) })) },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "notifications");
          const body = await parseBody(request, actionSchema);
          const now = new Date().toISOString();
          const audit = (action: string, id: string, after?: unknown) =>
            writeAuditLog(fs, {
              actorUid: user.uid,
              actorEmail: user.email ?? null,
              action,
              targetType: "announcement",
              targetId: id,
              reason: "Zillionaire announcements",
              after,
            }).catch(() => undefined);

          if (body.action === "save") {
            if (body.endDate && body.endDate <= body.startDate)
              throw new ApiError(
                400,
                "INVALID_DATES",
                "The end date must be after the start date.",
              );
            const id =
              body.id ?? "ann_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
            const existing = body.id ? await fs.getDoc("announcements/" + id) : null;
            if (body.id && !existing)
              throw new ApiError(404, "NOT_FOUND", "Announcement not found.");
            const doc = {
              ...(existing ?? {}),
              title: body.title,
              message: body.message,
              targetAudience: body.targetAudience,
              bannerType: body.bannerType,
              active: body.active,
              ctaText: body.ctaText || null,
              ctaLink: body.ctaLink || null,
              startDate: body.startDate,
              endDate: body.endDate,
              createdAt: existing?.["createdAt"] ?? now,
              createdBy: existing?.["createdBy"] ?? user.uid,
              updatedAt: now,
            };
            await fs.setDoc("announcements/" + id, doc);
            await audit(body.id ? "announcement.update" : "announcement.create", id, doc);
            return Response.json({ announcement: announcementFromDoc({ ...doc, __id: id }) });
          }

          const existing = await fs.getDoc("announcements/" + body.id);
          if (!existing) throw new ApiError(404, "NOT_FOUND", "Announcement not found.");

          if (body.action === "delete") {
            await fs.deleteDoc("announcements/" + body.id);
            await audit("announcement.delete", body.id, null);
            return Response.json({ deleted: true });
          }
          if (body.action === "toggle") {
            await fs.setDoc("announcements/" + body.id, {
              ...existing,
              active: body.active,
              updatedAt: now,
            });
            await audit(body.active ? "announcement.activate" : "announcement.deactivate", body.id);
            return Response.json({ ok: true });
          }

          // notify
          const item = announcementFromDoc({ ...existing, __id: body.id });
          if (item.notifiedAt)
            throw new ApiError(
              409,
              "ALREADY_SENT",
              "This announcement was already sent to inboxes.",
            );
          const uids = await audienceUids(fs, item.targetAudience);
          let sent = 0;
          for (let i = 0; i < uids.length; i += 25) {
            const batch = uids.slice(i, i + 25);
            const results = await Promise.allSettled(
              batch.map((uid) =>
                createInAppNotification(fs, uid, {
                  title: item.title,
                  body: item.message,
                  type: "announcement",
                  ...(item.ctaLink ? { deepLink: item.ctaLink } : {}),
                }),
              ),
            );
            sent += results.filter((r) => r.status === "fulfilled").length;
          }
          await fs.setDoc("announcements/" + body.id, {
            ...existing,
            notifiedAt: now,
            notifiedCount: sent,
            updatedAt: now,
          });
          await audit("announcement.notify", body.id, { audience: uids.length, sent });
          return Response.json({ sent, audience: uids.length });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
