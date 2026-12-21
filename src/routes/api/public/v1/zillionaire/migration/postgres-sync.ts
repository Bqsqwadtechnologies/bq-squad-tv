import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import { getSyncStatus, runSyncStep } from "@/lib/server/document-store-sync";

const runSchema = z
  .object({
    reset: z.boolean().optional(),
    budgetMs: z.number().int().min(2_000).max(50_000).optional(),
  })
  .strict();

async function requireOwner(request: Request) {
  const user = await requireUser(request);
  const fs = await Firestore.create();
  const access = await requireZillionaireModule(fs, user, "system");
  if (!access.isZillionaireOwner) {
    throw new ApiError(
      403,
      "OWNER_ONLY",
      "Only the primary Zillionaire owner can copy platform data.",
    );
  }
  return { user, fs };
}

export const Route = createFileRoute("/api/public/v1/zillionaire/migration/postgres-sync")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await requireOwner(request);
          return Response.json(await getSyncStatus(), { headers: { "cache-control": "no-store" } });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const { user, fs } = await requireOwner(request);
          const body = await parseBody(request, runSchema);
          const state = await runSyncStep({
            ...(body.reset !== undefined ? { reset: body.reset } : {}),
            ...(body.budgetMs !== undefined ? { budgetMs: body.budgetMs } : {}),
          });
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "data_store.postgres_sync",
            targetType: "platform",
            targetId: "fs_documents",
            actorEmail: user.email,
            reason: "Copy legacy Firestore data to the Cloud Postgres database",
            metadata: { status: state.status, copied: state.copied, scanned: state.scanned },
          }).catch(() => undefined);
          return Response.json(
            { backend: "postgres", state },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
