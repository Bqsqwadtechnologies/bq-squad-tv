import { createFileRoute } from "@tanstack/react-router";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { browserUploadOrigins } from "@/lib/server/storage/providers";
import { listRecentUploadDiagnostics } from "@/lib/server/storage/upload-diagnostics";
import { runUploadStorageCheck } from "@/lib/server/storage/upload-storage-check";

// Zillionaire "Upload health": recent upload failures (GET) and a live check
// of every storage location a phone uploads to (POST).
export const Route = createFileRoute("/api/public/v1/zillionaire/upload-diagnostics")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "storage");
          const events = await listRecentUploadDiagnostics(fs, 50);
          return Response.json({ events }, { headers: { "cache-control": "no-store" } });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "storage");
          await enforceRateLimit(fs, "upload-storage-check:" + user.uid, {
            limit: 6,
            windowMs: 10 * 60_000,
          });
          const origin = browserUploadOrigins(request)[0] ?? "https://tv.bqsqwad.com";
          const results = await runUploadStorageCheck(fs, origin);
          return Response.json(
            { origin, checkedAt: new Date().toISOString(), results },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
