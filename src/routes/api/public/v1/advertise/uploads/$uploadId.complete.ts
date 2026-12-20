import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import {
  AD_UPLOADS,
  deleteUploadedObject,
  adMediaUrl,
  statUploadedObject,
  uploadOriginFor,
} from "@/lib/server/ad-creative-storage";

/** Confirms the file reached its ads bucket intact and returns its streaming link. */
export const Route = createFileRoute("/api/public/v1/advertise/uploads/$uploadId/complete")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          if (!/^up_[a-f0-9]{20}$/.test(params.uploadId)) {
            throw new ApiError(400, "AD_UPLOAD_ID_INVALID", "The upload identifier is invalid.");
          }
          const fs = await Firestore.create();
          const doc = await fs.getDoc(`${AD_UPLOADS}/${params.uploadId}`);
          if (!doc || doc["uid"] !== user.uid) {
            throw new ApiError(404, "AD_UPLOAD_NOT_FOUND", "That upload wasn't found.");
          }
          const bucket = String(doc["bucket"]);
          const objectName = String(doc["objectName"]);
          const origin =
            typeof doc["origin"] === "string" ? doc["origin"] : uploadOriginFor(request);
          if (doc["status"] === "READY") {
            return Response.json({ url: adMediaUrl(origin, params.uploadId) });
          }
          const info = await statUploadedObject(bucket, objectName);
          if (!info) {
            throw new ApiError(409, "AD_UPLOAD_INCOMPLETE", "The file hasn't finished uploading.");
          }
          if (
            info.sizeBytes !== Number(doc["sizeBytes"]) ||
            info.contentType.toLowerCase() !== String(doc["contentType"])
          ) {
            await deleteUploadedObject(bucket, objectName);
            await fs.patchDoc(`${AD_UPLOADS}/${params.uploadId}`, { status: "REJECTED" });
            throw new ApiError(
              400,
              "AD_UPLOAD_MISMATCH",
              "The file didn't upload correctly. Try again.",
            );
          }
          const url = adMediaUrl(origin, params.uploadId);
          await fs.patchDoc(`${AD_UPLOADS}/${params.uploadId}`, {
            status: "READY",
            url,
            completedAt: new Date().toISOString(),
          });
          return Response.json({ url });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
