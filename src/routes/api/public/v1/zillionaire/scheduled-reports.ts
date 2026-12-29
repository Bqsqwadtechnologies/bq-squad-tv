import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { deliverReport, nextRunAfter, scheduleFromDoc } from "@/lib/server/scheduled-reports";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    id: z.string().regex(ID).optional(),
    name: z.string().trim().min(1).max(80),
    reportType: z.enum(["platform_summary", "status"]),
    frequency: z.enum(["daily", "weekly", "monthly"]),
    hourUtc: z.number().int().min(0).max(23),
    recipients: z.array(z.string().trim().toLowerCase().email()).min(1).max(10),
    active: z.boolean(),
  }),
  z.object({ action: z.literal("delete"), id: z.string().regex(ID) }),
  z.object({ action: z.literal("send_now"), id: z.string().regex(ID) }),
]);

/**
 * Zillionaire → Scheduled Reports. Saved schedules are emailed by the scheduled hook
 * (`/api/public/v1/hooks/reminders-deliver`) when due; "send now" emails one immediately.
 */
export const Route = createFileRoute("/api/public/v1/zillionaire/scheduled-reports")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "reports");
          const { rows } = await fs.queryAll("scheduledReports");
          return Response.json(
            {
              schedules: rows.map(scheduleFromDoc).sort((a, b) => a.name.localeCompare(b.name)),
              emailConfigured: Boolean(process.env["BREVO_API_KEY"]),
            },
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
          await requireZillionaireModule(fs, user, "reports");
          const body = await parseBody(request, actionSchema);
          const now = new Date();
          let id: string;
          let result: string | null = null;
          if (body.action === "save") {
            id = body.id ?? "rep_" + now.getTime().toString(36);
            const existing = body.id ? await fs.getDoc("scheduledReports/" + id) : null;
            if (body.id && !existing) throw new ApiError(404, "NOT_FOUND", "Schedule not found.");
            await fs.setDoc("scheduledReports/" + id, {
              ...(existing ?? {}),
              name: body.name,
              reportType: body.reportType,
              frequency: body.frequency,
              hourUtc: body.hourUtc,
              recipients: [...new Set(body.recipients)],
              active: body.active,
              nextRunAt: nextRunAfter(body.frequency, body.hourUtc, now).toISOString(),
              createdAt: existing?.["createdAt"] ?? now.toISOString(),
              updatedAt: now.toISOString(),
            });
          } else {
            id = body.id;
            const existing = await fs.getDoc("scheduledReports/" + id);
            if (!existing) throw new ApiError(404, "NOT_FOUND", "Schedule not found.");
            if (body.action === "delete") {
              await fs.deleteDoc("scheduledReports/" + id);
            } else {
              result = await deliverReport(fs, scheduleFromDoc({ ...existing, __id: id }), now);
              await fs.setDoc("scheduledReports/" + id, {
                ...existing,
                lastRunAt: now.toISOString(),
                lastResult: result,
              });
            }
          }
          await writeAuditLog(fs, {
            actorUid: user.uid,
            actorEmail: user.email ?? null,
            action: "scheduled_report." + body.action,
            targetType: "scheduledReport",
            targetId: id,
            reason: "Zillionaire scheduled reports",
          }).catch(() => undefined);
          return Response.json({ id, result });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
