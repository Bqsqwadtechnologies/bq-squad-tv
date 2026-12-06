import type { Firestore } from "./firebase-admin";
import { isSafeStoragePath } from "./storage/security";

/**
 * Everything a reviewer needs to decide on one approvals-inbox item:
 * the full record, who submitted it (account, producer / organization, channel),
 * where it came from (upload session, network origin), a playable preview and the
 * rights evidence. Secrets and tokens are stripped before anything leaves the server.
 */

const SENSITIVE_KEY =
  /(token|secret|password|passcode|private_?key|api_?key|stream_?key|credential|signature|otp|pin_?hash|refresh)/i;

export function sanitizeRecord(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (depth > 4) return "[nested]";
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitizeRecord(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (key === "__id") continue;
      if (SENSITIVE_KEY.test(key)) continue;
      out[key] = sanitizeRecord(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && value.length > 2000) return value.slice(0, 2000) + "…";
  return value;
}

const COLLECTION_BY_TYPE: Record<string, string> = {
  video: "contentAssets",
  episode: "contentAssets",
  artwork: "contentAssets",
  channel: "channels",
  live_stream: "channels",
  producer: "producers",
  provider: "providerAllowlist",
  payout: "payouts",
  content_report: "contentReports",
  ad_creative: "adCampaigns",
  legal_issue: "legalAcceptanceIssues",
  change_request: "changeRequests",
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    const s = str(value);
    if (s) return s;
  }
  return null;
}

async function signLovableSourcePath(path: string | null, seconds = 3600): Promise<string | null> {
  if (!path || !isSafeStoragePath(path)) return null;
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin.storage
      .from("bq-sqwad-source-media")
      .createSignedUrl(path, seconds);
    return data?.signedUrl ?? null;
  } catch {
    return null;
  }
}

/** A short-lived private link to the uploaded source file, wherever it is stored. */
async function signSourceMedia(
  fs: Firestore,
  asset: Record<string, unknown>,
): Promise<{ url: string | null; error: string | null }> {
  const key = firstString(asset["sourceObjectKey"], asset["sourcePath"], asset["mediaStoragePath"]);
  if (!key) return { url: null, error: "No uploaded file is attached to this title yet." };
  const destinationId = firstString(
    asset["sourceDestinationId"],
    asset["mediaSourceDestinationId"],
  );
  const bucket = firstString(asset["sourceBucket"], asset["mediaSourceBucket"]);
  try {
    const { loadSourceStorageConfiguration, createStorageDownloadTarget } =
      await import("./storage/transfers");
    const config = await loadSourceStorageConfiguration(fs, {
      ...(destinationId ? { sourceDestinationId: destinationId } : {}),
      ...(bucket ? { sourceBucket: bucket } : {}),
    });
    const target = await createStorageDownloadTarget(config, key, 3600);
    return { url: target.signedUrl, error: null };
  } catch (error) {
    // Older uploads may still sit in the primary bucket without a destination binding.
    const fallback = !destinationId ? await signLovableSourcePath(key) : null;
    if (fallback) return { url: fallback, error: null };
    return {
      url: null,
      error:
        error instanceof Error
          ? `The file could not be opened for preview: ${error.message}`
          : "The file could not be opened for preview.",
    };
  }
}

async function safeGet(fs: Firestore, path: string): Promise<Record<string, unknown> | null> {
  try {
    return await fs.getDoc(path);
  } catch {
    return null;
  }
}

export async function loadApprovalDetail(fs: Firestore, compoundId: string) {
  const [type, rawId] = compoundId.split(":");
  if (!type || !rawId || !/^[A-Za-z0-9_.-]{1,200}$/.test(rawId)) {
    return { found: false as const, error: "Invalid item id." };
  }
  const collection = COLLECTION_BY_TYPE[type] ?? "approvals";
  const record = await safeGet(fs, `${collection}/${rawId}`);
  if (!record) return { found: false as const, error: "This item no longer exists." };

  const submitterUid = firstString(
    record["ownerUid"],
    record["producerUid"],
    record["creatorUid"],
    record["advertiserUid"],
    record["submitterUid"],
    record["reporterUid"],
    record["userUid"],
    type === "producer" ? rawId : null,
  );
  const channelId = firstString(record["channelId"]);

  const [account, producer, channel, history] = await Promise.all([
    submitterUid ? safeGet(fs, `users/${submitterUid}`) : Promise.resolve(null),
    submitterUid ? safeGet(fs, `producers/${submitterUid}`) : Promise.resolve(null),
    channelId ? safeGet(fs, `channels/${channelId}`) : Promise.resolve(null),
    fs
      .query("auditLog", {
        filters: [{ field: "targetId", op: "EQUAL", value: rawId }],
        limit: 25,
      })
      .catch(() => [] as Array<Record<string, unknown>>),
  ]);

  const organization = firstString(
    producer?.["companyName"],
    producer?.["organizationName"],
    producer?.["businessName"],
    producer?.["legalName"],
    producer?.["legalEntityName"],
    producer?.["brandName"],
    producer?.["studioName"],
    producer?.["displayName"],
    producer?.["name"],
    record["organizationName"],
    record["ownerName"],
  );

  const isContent = collection === "contentAssets";
  let uploadSession: Record<string, unknown> | null = null;
  let preview: { url: string | null; error: string | null; mimeType: string | null } | null = null;
  let evidenceUrl: string | null = null;
  let posterUrl: string | null = null;

  if (isContent) {
    const mediaPath = firstString(record["mediaStoragePath"], record["sourcePath"]);
    const [sessions, signed] = await Promise.all([
      mediaPath
        ? fs
            .query("producerUploadSessions", {
              filters: [{ field: "storagePath", op: "EQUAL", value: mediaPath }],
              limit: 1,
            })
            .catch(() => [] as Array<Record<string, unknown>>)
        : Promise.resolve([] as Array<Record<string, unknown>>),
      signSourceMedia(fs, record),
    ]);
    const sessionId = firstString(record["mediaUploadSessionId"]);
    uploadSession =
      (sessionId && /^[A-Za-z0-9_-]{1,120}$/.test(sessionId)
        ? await safeGet(fs, `producerUploadSessions/${sessionId}`)
        : null) ??
      sessions[0] ??
      null;
    const filename = firstString(record["sourceFilename"], uploadSession?.["filename"]) || "";
    const ext = filename.toLowerCase().split(".").pop() || "";
    const mimeType =
      firstString(record["declaredMimeType"], uploadSession?.["mimeType"]) ||
      (ext === "mp4" || ext === "m4v"
        ? "video/mp4"
        : ext === "webm"
          ? "video/webm"
          : ext === "mov"
            ? "video/quicktime"
            : ext === "mkv"
              ? "video/x-matroska"
              : null);
    preview = { ...signed, mimeType };

    const license = (record["license"] as Record<string, unknown> | undefined) || {};
    evidenceUrl = await signLovableSourcePath(
      firstString(license["evidencePath"], record["rightsEvidencePath"]),
      900,
    );
    const posterPath = firstString(record["posterPath"]);
    posterUrl =
      firstString(record["posterUrl"], record["thumbnailUrl"]) ||
      (await signLovableSourcePath(posterPath));
  }

  const latestHistory = [...history]
    .sort((a, b) => String(b["createdAt"] || "").localeCompare(String(a["createdAt"] || "")))
    .slice(0, 25)
    .map((h) => ({
      action: str(h["action"]),
      actorUid: str(h["actorUid"]),
      actorEmail: str(h["actorEmail"]),
      reason: str(h["reason"]),
      createdAt: str(h["createdAt"]),
    }));

  return {
    found: true as const,
    id: compoundId,
    type,
    collection,
    submitter: {
      uid: submitterUid,
      name: firstString(
        account?.["displayName"],
        account?.["fullName"],
        account?.["name"],
        record["ownerName"],
        producer?.["displayName"],
      ),
      email: firstString(account?.["email"], record["ownerEmail"], producer?.["email"]),
      phone: firstString(account?.["phone"], account?.["phoneNumber"], producer?.["phone"]),
      country: firstString(account?.["country"], account?.["countryCode"], producer?.["country"]),
      accountCreatedAt: firstString(account?.["createdAt"]),
      organization,
      producerKycStatus: firstString(producer?.["kycStatus"], producer?.["verificationStatus"]),
      producerPublicId: firstString(producer?.["publicId"], record["producerPublicId"]),
      producerSlug: firstString(producer?.["slug"], record["producerSlug"]),
    },
    origin: isContent
      ? {
          submittedFrom: sanitizeRecord(record["submittedFrom"] ?? null),
          uploadSessionId: firstString(uploadSession?.["id"], uploadSession?.["__id"]),
          uploadStartedAt: firstString(uploadSession?.["createdAt"]),
          uploadCompletedAt: firstString(
            uploadSession?.["uploadedAt"],
            uploadSession?.["verifiedAt"],
          ),
          uploadStatus: firstString(uploadSession?.["status"]),
          storageBucket: firstString(
            record["sourceBucket"],
            record["mediaSourceBucket"],
            uploadSession?.["bucket"],
          ),
          storageDestinationId: firstString(
            record["sourceDestinationId"],
            record["mediaSourceDestinationId"],
            uploadSession?.["destinationId"],
          ),
          storagePath: firstString(
            record["sourceObjectKey"],
            record["sourcePath"],
            record["mediaStoragePath"],
          ),
          filename: firstString(record["sourceFilename"], uploadSession?.["filename"]),
          sizeBytes:
            typeof record["actualSizeBytes"] === "number"
              ? record["actualSizeBytes"]
              : typeof uploadSession?.["verifiedSizeBytes"] === "number"
                ? uploadSession["verifiedSizeBytes"]
                : typeof uploadSession?.["declaredSizeBytes"] === "number"
                  ? uploadSession["declaredSizeBytes"]
                  : null,
          clientFileHash: firstString(record["clientFileHash"], uploadSession?.["clientFileHash"]),
        }
      : null,
    preview,
    posterUrl,
    evidenceUrl,
    pricing: isContent
      ? {
          pricingMode: firstString(record["pricingMode"]),
          basePricePerMinuteUsdMinor:
            typeof record["basePricePerMinuteUsdMinor"] === "number"
              ? record["basePricePerMinuteUsdMinor"]
              : null,
          ratePerMinuteByCurrency: sanitizeRecord(record["ratePerMinuteByCurrency"] ?? null),
        }
      : null,
    record: sanitizeRecord(record),
    account: sanitizeRecord(account),
    producer: sanitizeRecord(producer),
    channel: sanitizeRecord(channel),
    uploadSession: sanitizeRecord(uploadSession),
    history: latestHistory,
  };
}
