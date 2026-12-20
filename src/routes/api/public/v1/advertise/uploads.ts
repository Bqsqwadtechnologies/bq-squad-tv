import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  AD_UPLOADS,
  openResumableUpload,
  uploadOriginFor,
  validateAdUpload,
} from "@/lib/server/ad-creative-storage";

const schema = z.object({
  kind: z.enum(["image", "video", "document"]),
  contentType: z.string().min(3).max(100),
  sizeBytes: z.number().int().positive(),
});

function randomId(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Starts an ad file upload to Firebase Storage and returns where the browser sends the file. */
export const Route = createFileRoute("/api/public/v1/advertise/uploads")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, schema);
          const ext = validateAdUpload(body.kind, body.contentType, body.sizeBytes);
          const origin = uploadOriginFor(request);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "advertise-upload:" + user.uid, {
            limit: 40,
            windowMs: 60 * 60_000,
          });
          const uploadId = "up_" + randomId(10);
          const objectName = `adCreatives/${user.uid}/${uploadId}.${ext}`;
          const downloadToken = crypto.randomUUID();
          const { bucket, uploadUrl } = await openResumableUpload({
            objectName,
            contentType: body.contentType,
            sizeBytes: body.sizeBytes,
            origin,
            downloadToken,
          });
          await fs.setDoc(`${AD_UPLOADS}/${uploadId}`, {
            uid: user.uid,
            kind: body.kind,
            contentType: body.contentType.toLowerCase(),
            sizeBytes: body.sizeBytes,
            bucket,
            objectName,
            downloadToken,
            status: "UPLOADING",
            createdAt: new Date().toISOString(),
          });
          return Response.json({ uploadId, uploadUrl });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
