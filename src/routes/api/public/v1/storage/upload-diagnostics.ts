import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { recordUploadDiagnostic } from "@/lib/server/storage/upload-diagnostics";

// The browser reports which upload step failed (host name, byte counts and
// status code only). Signed links and tokens are never accepted or stored.
const bodySchema = z.object({
  flow: z.enum(["zillionaire", "producer"]),
  stage: z.enum(["transfer", "relay", "complete"]),
  attempt: z.enum(["pool", "primary", "relay"]),
  outcome: z.enum(["ok", "failed"]),
  storageHost: z.string().max(253).optional(),
  assetId: z.string().max(100).optional(),
  uploadSessionId: z.string().max(100).optional(),
  sentBytes: z.number().nonnegative().optional(),
  totalBytes: z.number().nonnegative().optional(),
  httpStatus: z.number().int().min(0).max(999).optional(),
  errorKind: z.string().max(60).optional(),
  userAgent: z.string().max(400).optional(),
});

export const Route = createFileRoute("/api/public/v1/storage/upload-diagnostics")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, bodySchema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "upload-diagnostics:" + user.uid, {
            limit: 30,
            windowMs: 10 * 60_000,
          });
          await recordUploadDiagnostic(fs, {
            uid: user.uid,
            flow: body.flow,
            stage: body.stage,
            attempt: body.attempt,
            outcome: body.outcome,
            storage: body.storageHost ?? null,
            assetId: body.assetId ?? null,
            uploadSessionId: body.uploadSessionId ?? null,
            sentBytes: body.sentBytes ?? null,
            totalBytes: body.totalBytes ?? null,
            httpStatus: body.httpStatus ?? null,
            errorKind: body.errorKind ?? null,
            userAgent: body.userAgent ?? null,
          });
          return Response.json({ recorded: true }, { headers: { "cache-control": "no-store" } });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
