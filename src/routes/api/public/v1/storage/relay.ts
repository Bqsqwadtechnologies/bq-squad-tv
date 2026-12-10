import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  createStorageUploadTarget,
  loadSourceStorageConfiguration,
} from "@/lib/server/storage/transfers";
import { recordUploadDiagnostic } from "@/lib/server/storage/upload-diagnostics";

/**
 * Last-resort upload path. Normally the browser sends the video straight to
 * storage. When the phone's browser can't reach storage directly (blocked by
 * storage settings or by the network), it sends the file here instead, to our
 * own website, and the server passes it on to the same private storage
 * location. The file is streamed, never held in memory, and the caller must
 * own the pending upload.
 */
export const RELAY_MAX_BYTES = 95 * 1024 * 1024;

type FixedLengthStreamCtor = new (length: number) => {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};

function streamWithLength(
  body: ReadableStream<Uint8Array>,
  length: number,
): ReadableStream<Uint8Array> {
  // On Cloudflare Workers this keeps a Content-Length on the outgoing request,
  // which storage providers require for a single PUT.
  const Fixed = (globalThis as { FixedLengthStream?: FixedLengthStreamCtor }).FixedLengthStream;
  if (!Fixed) return body;
  const fixed = new Fixed(length);
  void body.pipeTo(fixed.writable).catch(() => undefined);
  return fixed.readable;
}

export const Route = createFileRoute("/api/public/v1/storage/relay")({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        let fsRef: Firestore | null = null;
        let uidRef = "";
        const url = new URL(request.url);
        const assetId = url.searchParams.get("assetId") ?? "";
        const uploadSessionId = url.searchParams.get("uploadSessionId") ?? "";
        const declared = Number(request.headers.get("content-length") ?? "0");
        try {
          const user = await requireUser(request);
          uidRef = user.uid;
          const fs = await Firestore.create();
          fsRef = fs;
          await enforceRateLimit(fs, "storage-relay:" + user.uid, {
            limit: 10,
            windowMs: 10 * 60_000,
          });
          if (!request.body || !Number.isSafeInteger(declared) || declared < 1) {
            throw new ApiError(411, "UPLOAD_LENGTH_REQUIRED", "The upload size is missing.");
          }
          if (declared > RELAY_MAX_BYTES) {
            throw new ApiError(
              413,
              "UPLOAD_TOO_LARGE_FOR_RELAY",
              "This video is too large for the backup upload path.",
            );
          }

          let configurationSource: Record<string, unknown>;
          let objectKey = "";
          let expectedSize = 0;
          let contentType = "application/octet-stream";
          if (/^[A-Za-z0-9_-]{1,100}$/.test(assetId)) {
            const asset = await fs.getDoc("contentAssets/" + assetId);
            if (!asset || asset["ownerUid"] !== user.uid)
              throw new ApiError(404, "UPLOAD_NOT_FOUND", "This upload does not exist.");
            if (asset["status"] !== "uploading")
              throw new ApiError(
                409,
                "UPLOAD_NOT_PENDING",
                "This upload is no longer awaiting a file.",
              );
            const expires =
              typeof asset["uploadExpiresAt"] === "string"
                ? Date.parse(asset["uploadExpiresAt"])
                : 0;
            if (!Number.isFinite(expires) || Date.now() >= expires)
              throw new ApiError(410, "UPLOAD_INTENT_EXPIRED", "The upload link has expired.");
            configurationSource = asset;
            objectKey =
              typeof asset["sourceObjectKey"] === "string"
                ? asset["sourceObjectKey"]
                : typeof asset["sourcePath"] === "string"
                  ? asset["sourcePath"]
                  : "";
            expectedSize =
              typeof asset["declaredSizeBytes"] === "number" ? asset["declaredSizeBytes"] : 0;
            contentType =
              typeof asset["declaredMimeType"] === "string"
                ? asset["declaredMimeType"]
                : contentType;
          } else if (/^[A-Za-z0-9_-]{1,100}$/.test(uploadSessionId)) {
            const session = await fs.getDoc("producerUploadSessions/" + uploadSessionId);
            if (!session || session["uid"] !== user.uid)
              throw new ApiError(404, "UPLOAD_NOT_FOUND", "This upload does not exist.");
            if (session["status"] !== "uploading")
              throw new ApiError(
                409,
                "UPLOAD_NOT_PENDING",
                "This upload is no longer awaiting a file.",
              );
            const expires =
              typeof session["expiresAt"] === "string" ? Date.parse(session["expiresAt"]) : 0;
            if (!Number.isFinite(expires) || Date.now() >= expires)
              throw new ApiError(410, "UPLOAD_INTENT_EXPIRED", "The upload link has expired.");
            configurationSource = {
              sourceDestinationId:
                typeof session["destinationId"] === "string" ? session["destinationId"] : null,
              sourceBucket:
                typeof session["bucket"] === "string" ? session["bucket"] : "bq-sqwad-source-media",
            };
            objectKey = typeof session["storagePath"] === "string" ? session["storagePath"] : "";
            expectedSize =
              typeof session["declaredSizeBytes"] === "number" ? session["declaredSizeBytes"] : 0;
            contentType =
              typeof session["contentType"] === "string" ? session["contentType"] : contentType;
          } else {
            throw new ApiError(400, "UPLOAD_NOT_FOUND", "This upload does not exist.");
          }
          if (!objectKey || expectedSize !== declared)
            throw new ApiError(
              400,
              "UPLOAD_SIZE_MISMATCH",
              "The file size does not match the upload that was started.",
            );

          const configuration = await loadSourceStorageConfiguration(fs, configurationSource);
          const target = await createStorageUploadTarget(configuration, objectKey, 900);
          const response = await fetch(target.signedUrl, {
            method: "PUT",
            headers: { "content-type": contentType, "content-length": String(declared) },
            body: streamWithLength(request.body, declared),
            // Required by the fetch spec for streamed request bodies.
            duplex: "half",
          } as RequestInit & { duplex: "half" });
          const responseText = response.ok
            ? ""
            : (await response.text().catch(() => "")).slice(0, 300);
          if (response.ok) await response.body?.cancel().catch(() => undefined);
          await recordUploadDiagnostic(fs, {
            uid: user.uid,
            flow: assetId ? "zillionaire" : "producer",
            stage: "relay",
            attempt: "relay",
            outcome: response.ok ? "ok" : "failed",
            storage: target.signedUrl,
            providerType: configuration.metadata.providerType,
            destinationId: configuration.metadata.destinationId ?? null,
            assetId: assetId || null,
            uploadSessionId: uploadSessionId || null,
            sentBytes: response.ok ? declared : null,
            totalBytes: declared,
            httpStatus: response.status,
            errorKind: response.ok
              ? null
              : (responseText.match(/<Code>([^<]{1,60})<\/Code>/)?.[1] ??
                responseText
                  .match(/"error"\s*:\s*"([A-Za-z0-9_ -]{1,60})"/)?.[1]
                  ?.replace(/ /g, "_") ??
                "STORAGE_REJECTED"),
          });
          if (!response.ok)
            throw new ApiError(
              502,
              "UPLOAD_RELAY_FAILED",
              "The video could not be saved to storage. Please try again.",
            );
          return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
        } catch (error) {
          if (fsRef && !(error instanceof ApiError && error.code === "UPLOAD_RELAY_FAILED")) {
            await recordUploadDiagnostic(fsRef, {
              uid: uidRef,
              flow: assetId ? "zillionaire" : "producer",
              stage: "relay",
              attempt: "relay",
              outcome: "failed",
              assetId: assetId || null,
              uploadSessionId: uploadSessionId || null,
              totalBytes: Number.isFinite(declared) ? declared : null,
              httpStatus: error instanceof ApiError ? error.status : 500,
              errorKind: error instanceof ApiError ? error.code : "UNEXPECTED",
              detail: error instanceof ApiError ? null : String(error),
            });
          }
          return errorBody(error);
        }
      },
    },
  },
});
