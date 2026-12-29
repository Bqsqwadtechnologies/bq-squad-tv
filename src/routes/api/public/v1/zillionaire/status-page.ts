import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { recordHealthSnapshot, uptimeFromSnapshots } from "@/lib/server/ops-health";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("open"),
    title: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(1000),
    severity: z.enum(["minor", "major"]),
    components: z.array(z.string().max(40)).max(10).default([]),
  }),
  z.object({
    action: z.literal("update"),
    id: z.string().regex(ID),
    message: z.string().trim().min(1).max(1000),
  }),
  z.object({
    action: z.literal("resolve"),
    id: z.string().regex(ID),
    message: z.string().trim().max(1000).default("Resolved."),
  }),
]);

/**
 * Zillionaire → Status Page. GET runs the live health checks now (and saves one result at
 * most every 5 minutes; the cron hook saves the rest), with 30-day uptime from saved results
 * and incident notes. POST opens, updates or resolves an incident note.
 */
export const Route = createFileRoute("/api/public/v1/zillionaire/status-page")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "system");
          const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
          const [snapshot, history, incidents] = await Promise.all([
            recordHealthSnapshot(fs),
            fs
              .queryAll("statusChecks", {
                filters: [{ field: "createdAt", op: "GREATER_THAN_OR_EQUAL", value: since }],
                maxDocs: 20_000,
              })
              .then((r) => r.rows)
              .catch(() => []),
            fs
              .queryAll("statusIncidents")
              .then((r) => r.rows)
              .catch(() => []),
          ]);
          return Response.json(
            {
              ...snapshot,
              uptime30d: uptimeFromSnapshots(history),
              firstSampleAt:
                history
                  .map((h) => String(h["createdAt"] ?? ""))
                  .filter(Boolean)
                  .sort()[0] ?? null,
              incidents: incidents
                .map((i) => ({
                  id: i.__id,
                  title: i["title"],
                  severity: i["severity"],
                  components: i["components"] ?? [],
                  status: i["status"],
                  updates: i["updates"] ?? [],
                  openedAt: i["openedAt"],
                  resolvedAt: i["resolvedAt"] ?? null,
                }))
                .sort((a, b) => String(b.openedAt).localeCompare(String(a.openedAt)))
                .slice(0, 50),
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
          await requireZillionaireModule(fs, user, "system");
          const body = await parseBody(request, actionSchema);
          const now = new Date().toISOString();
          let id: string;
          if (body.action === "open") {
            id = "inc_" + Date.now().toString(36);
            await fs.setDoc("statusIncidents/" + id, {
              title: body.title,
              severity: body.severity,
              components: body.components,
              status: "open",
              updates: [{ at: now, message: body.message, by: user.uid }],
              openedAt: now,
              resolvedAt: null,
            });
          } else {
            id = body.id;
            const existing = await fs.getDoc("statusIncidents/" + id);
            if (!existing) throw new ApiError(404, "NOT_FOUND", "Incident not found.");
            const updates = Array.isArray(existing["updates"]) ? existing["updates"] : [];
            await fs.setDoc("statusIncidents/" + id, {
              ...existing,
              status: body.action === "resolve" ? "resolved" : existing["status"],
              resolvedAt: body.action === "resolve" ? now : (existing["resolvedAt"] ?? null),
              updates: [...updates, { at: now, message: body.message, by: user.uid }],
            });
          }
          await writeAuditLog(fs, {
            actorUid: user.uid,
            actorEmail: user.email ?? null,
            action: "status_incident." + body.action,
            targetType: "statusIncident",
            targetId: id,
            reason: "Zillionaire status page",
          }).catch(() => undefined);
          return Response.json({ id });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
