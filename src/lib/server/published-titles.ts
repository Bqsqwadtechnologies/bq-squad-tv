// Published titles: what viewers can browse, search and watch once a reviewer approves them.
import type { Firestore } from "./firebase-admin";
import { normalizeCastMembers, type CastMember } from "@/lib/cast";
import { isAvailableInRegion } from "./region-availability";
import { isReleased } from "../title-schedule";
import { hasHlsOutput, isProgressiveLive, progressiveSourceKey } from "./progressive-playback";
import { isServerVideoConversionEnabled } from "./flags";

type Doc = Record<string, unknown> & { __id?: string };

/** Categories a reviewer files an approved title under. Shelves read these names. */
export const TITLE_CATEGORIES = [
  "Movies",
  "Series",
  "Kids",
  "Documentary",
  "Music",
  "Comedy",
  "Sports",
  "News",
  "Faith",
  "Entertainment",
] as const;
export type TitleCategory = (typeof TITLE_CATEGORIES)[number];

export function parseTitleCategory(value: unknown): TitleCategory | null {
  if (typeof value !== "string") return null;
  const wanted = value.trim().toLowerCase();
  return TITLE_CATEGORIES.find((c) => c.toLowerCase() === wanted) ?? null;
}

/** A channel that can carry on-demand titles for viewers. */
export function isPlaybackChannel(channel: Doc | null | undefined): boolean {
  if (!channel) return false;
  if (String(channel["status"] ?? "").toUpperCase() === "SUSPENDED") return false;
  if (channel["published"] === true) return true;
  // The platform media library is hidden from channel lists but carries published titles.
  return channel["isSystemLibrary"] === true && channel["ownerUid"] === "platform";
}

/** True when a title has finished processing and been put live. */
export function isTitleLive(asset: Doc | null | undefined): boolean {
  if (!asset) return false;
  return (
    asset["status"] === "ready" &&
    asset["contentStatus"] === "published" &&
    asset["published"] !== false &&
    asset["approvalStatus"] !== "rejected" &&
    asset["testOnly"] !== true
  );
}

/** Live for viewers right now: processed, published and past any scheduled go-live time. */
export function isTitleVisibleToViewers(
  asset: Doc | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  return isTitleLive(asset) && isReleased(asset, nowMs);
}

export { hasHlsOutput, progressiveSourceKey, isProgressiveLive };

/**
 * A browser-playable output exists for this title: processed HLS, or a verified MP4/WebM
 * upload that has been switched to instant progressive playback (see progressive-playback.ts).
 */
export function hasPlayableOutput(asset: Doc): boolean {
  return hasHlsOutput(asset) || isProgressiveLive(asset);
}

/**
 * Fields that put an approved title live on its uploaded MP4/WebM straight away, or null when
 * the title already has HLS output or its source cannot be streamed progressively.
 */
export function progressivePlaybackFields(asset: Doc): Record<string, unknown> | null {
  if (hasHlsOutput(asset)) return null;
  const key = progressiveSourceKey(asset);
  if (!key) return null;
  return { playbackProtocol: "progressive", progressiveSourceKey: key };
}

const IN_FLIGHT = [
  "uploading",
  "uploaded",
  "uploaded_pending_transcode",
  "queued",
  "processing",
  "verifying",
];
export function isProcessing(asset: Doc): boolean {
  const status = String(asset["status"] ?? "").toLowerCase();
  return (
    IN_FLIGHT.includes(status) ||
    asset["transcodeJobStatus"] === "queued" ||
    asset["transcodeJobStatus"] === "processing"
  );
}

/**
 * The reviewer's approval is the platform's rights decision: the license becomes verified for
 * commercial streaming in every region and on every platform. Producer-declared territories are
 * kept for the record.
 */
export function buildApprovedLicense(
  existing: unknown,
  reviewerUid: string,
  nowIso: string,
): Record<string, unknown> {
  const current =
    existing && typeof existing === "object" ? { ...(existing as Record<string, unknown>) } : {};
  const validUntilRaw = current["validUntil"];
  const validUntil =
    typeof validUntilRaw === "string" && Date.parse(validUntilRaw) > Date.now()
      ? validUntilRaw
      : new Date(Date.parse(nowIso) + 100 * 365 * 24 * 3600_000).toISOString();
  const validFromRaw = current["validFrom"];
  return {
    ...current,
    declaredTerritoryCodes: Array.isArray(current["territoryCodes"])
      ? current["territoryCodes"]
      : [],
    declaredPlatforms: Array.isArray(current["platforms"]) ? current["platforms"] : [],
    status: "verified",
    verificationStatus: "verified",
    commercialStreamingAllowed: true,
    payPerMinuteAllowed: true,
    territoryCodes: ["*"],
    platforms: ["*"],
    validFrom:
      typeof validFromRaw === "string" && Date.parse(validFromRaw) <= Date.parse(nowIso)
        ? validFromRaw
        : nowIso,
    validUntil,
    verifiedAt: nowIso,
    verifiedBy: reviewerUid,
  };
}

/**
 * Producer submissions arrive without a channel. Each producer gets one on-demand channel that
 * carries their approved titles so playback revenue settles to them.
 */
export async function ensureProducerTitleChannel(
  fs: Firestore,
  producerUid: string,
  producerName: string,
): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(producerUid)) {
    throw new Error("This title has no valid producer account to publish under.");
  }
  const channelId = "vod_" + producerUid;
  const path = "channels/" + channelId;
  const existing = await fs.getDoc(path);
  if (existing) {
    if (existing["ownerUid"] !== producerUid) {
      throw new Error("The producer's title channel is not configured safely.");
    }
    if (existing["published"] !== true) {
      await fs.patchDoc(path, { published: true, updatedAt: new Date().toISOString() });
    }
    return channelId;
  }
  const now = new Date().toISOString();
  const doc = {
    channelId,
    slug: channelId.toLowerCase().replace(/_/g, "-"),
    title: producerName ? producerName + " Titles" : "Producer Titles",
    name: producerName ? producerName + " Titles" : "Producer Titles",
    description: "On-demand titles from " + (producerName || "this producer") + ".",
    ownerUid: producerUid,
    type: "producer",
    channelType: "on_demand",
    category: "On demand",
    deliveryMode: "bq_hosted",
    status: "ACTIVE",
    published: true,
    isProducerTitleChannel: true,
    hideFromChannelList: true,
    currency: "USD",
    ratePerMinuteMinor: 0,
    adultOnly: false,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await fs.setDoc(path, doc, { mustNotExist: true });
  } catch (error) {
    const raced = await fs.getDoc(path);
    if (!raced || raced["ownerUid"] !== producerUid) throw error;
  }
  return channelId;
}

/**
 * Queues processing for an approved title whose uploaded source has never been processed.
 * Returns the asset fields to write, or null when nothing needs queuing.
 */
export async function queueTranscodeForApprovedTitle(
  fs: Firestore,
  assetId: string,
  asset: Doc,
  channelId: string,
  nowIso: string,
): Promise<Record<string, unknown> | null> {
  // Progressive (instant) playback still needs HLS, so only processed output skips queuing.
  if (hasHlsOutput(asset)) return null;
  // Server conversion is switched off: approved titles play their uploaded file directly.
  if (!(await isServerVideoConversionEnabled(fs))) return null;
  const liveOnSource = asset["status"] === "ready" && asset["playbackProtocol"] === "progressive";
  const sourceKey =
    (typeof asset["sourceObjectKey"] === "string" && asset["sourceObjectKey"]) ||
    (typeof asset["sourcePath"] === "string" && asset["sourcePath"]) ||
    (typeof asset["mediaStoragePath"] === "string" && asset["mediaStoragePath"]) ||
    null;
  if (!sourceKey) return null;
  const jobPath = "videoTranscodeJobs/" + assetId;
  const existingJob = await fs.getDoc(jobPath);
  // An asset can be marked "processing" while no job exists (or the job finished without
  // output). Only a job that is genuinely queued or running means nothing needs queuing.
  if (existingJob && ["queued", "processing"].includes(String(existingJob["status"]))) {
    if (asset["status"] === "uploaded_pending_transcode") return null;
    // Live on its uploaded file: keep it watchable; the worker accepts this state.
    if (liveOnSource) return { transcodeJobStatus: String(existingJob["status"]) };
    // The job exists but the title is not in the state the worker claims from: repair it.
    return {
      status: "uploaded_pending_transcode",
      transcodeJobStatus: String(existingJob["status"]),
    };
  }
  if (existingJob && existingJob["status"] === "completed" && hasHlsOutput(asset)) return null;
  const sourceDestinationId =
    (typeof asset["sourceDestinationId"] === "string" && asset["sourceDestinationId"]) ||
    (typeof asset["mediaSourceDestinationId"] === "string" && asset["mediaSourceDestinationId"]) ||
    null;
  const sourceBucket =
    (typeof asset["sourceBucket"] === "string" && asset["sourceBucket"]) ||
    (typeof asset["mediaSourceBucket"] === "string" && asset["mediaSourceBucket"]) ||
    "bq-sqwad-source-media";
  let sizeBytes =
    typeof asset["actualSizeBytes"] === "number" && asset["actualSizeBytes"] > 0
      ? asset["actualSizeBytes"]
      : typeof asset["declaredSizeBytes"] === "number" && asset["declaredSizeBytes"] > 0
        ? asset["declaredSizeBytes"]
        : typeof asset["sizeBytes"] === "number" && asset["sizeBytes"] > 0
          ? asset["sizeBytes"]
          : 0;
  if (!sizeBytes && typeof asset["mediaUploadSessionId"] === "string") {
    // Producer submissions keep the verified size on their upload session.
    const session = await fs
      .getDoc("producerUploadSessions/" + asset["mediaUploadSessionId"])
      .catch(() => null);
    const verified = session?.["verifiedSizeBytes"] ?? session?.["sizeBytes"];
    if (typeof verified === "number" && verified > 0) sizeBytes = verified;
  }
  if (!sizeBytes) return null;
  const ownerUid =
    typeof asset["ownerUid"] === "string" ? asset["ownerUid"] : String(asset["producerUid"] ?? "");
  await fs.setDoc(jobPath, {
    assetId,
    channelId,
    ownerUid,
    sourceDestinationId: sourceDestinationId ?? "lovable-source-legacy",
    sourceBucket,
    sourcePath: sourceKey,
    sourceObjectKey: sourceKey,
    sourceFilename: typeof asset["sourceFilename"] === "string" ? asset["sourceFilename"] : null,
    sourceSizeBytes: sizeBytes,
    transcodeProfile:
      asset["transcodeProfile"] === "economy" || asset["transcodeProfile"] === "high"
        ? asset["transcodeProfile"]
        : "standard",
    outputDestinationId: null,
    outputPrefix: null,
    status: "queued",
    workerStatus: "waiting_for_worker",
    stage: "queued",
    progress: 0,
    overallProgress: 0,
    lastErrorCode: null,
    nextAttemptAt: null,
    attempts: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  return {
    // A title already live on its uploaded file stays "ready" while HLS is built.
    ...(liveOnSource ? {} : { status: "uploaded_pending_transcode" }),
    transcodeJobStatus: "queued",
    transcodeErrorCode: null,
    processingStage: "queued",
    processingProgress: 0,
    processingUpdatedAt: nowIso,
    sourcePath: sourceKey,
    sourceObjectKey: sourceKey,
    sourceBucket,
    ...(sourceDestinationId ? { sourceDestinationId } : {}),
    ...(sizeBytes ? { actualSizeBytes: sizeBytes } : {}),
  };
}

export type TitleSummary = {
  id: string;
  title: string;
  category: string;
  genre: string | null;
  posterUrl: string | null;
  channelId: string;
  channelTitle: string;
  durationSeconds: number;
  averageStars: number;
  ratingCount: number;
  viewsCount: number;
  likesCount: number;
  pricingMode: "free" | "per_minute";
  publishedAt: string | null;
  /** Tagged cast, only when the caller asks for it (search). */
  castMembers?: CastMember[];
};

export function toTitleSummary(
  asset: Doc,
  id: string,
  channelTitle: string,
  includeCast = false,
): TitleSummary {
  return {
    ...(includeCast ? { castMembers: normalizeCastMembers(asset) } : {}),
    id,
    title: typeof asset["title"] === "string" ? asset["title"] : "Untitled",
    category: typeof asset["category"] === "string" ? asset["category"] : "Entertainment",
    genre: typeof asset["genre"] === "string" ? asset["genre"] : null,
    posterUrl:
      typeof asset["posterUrl"] === "string"
        ? asset["posterUrl"]
        : typeof asset["thumbnailUrl"] === "string"
          ? asset["thumbnailUrl"]
          : null,
    channelId: typeof asset["channelId"] === "string" ? asset["channelId"] : "",
    channelTitle,
    durationSeconds: Number(asset["durationSeconds"] || 0),
    averageStars: Number(asset["averageStars"] || 0),
    ratingCount: Number(asset["ratingCount"] || 0),
    viewsCount: Math.max(0, Math.floor(Number(asset["viewsCount"] || 0))),
    likesCount: Math.max(0, Math.floor(Number(asset["likesCount"] || 0))),
    pricingMode: asset["pricingMode"] === "per_minute" ? "per_minute" : "free",
    publishedAt: typeof asset["publishedAt"] === "string" ? asset["publishedAt"] : null,
  };
}

/** Every live title a viewer may see, featured first, then newest. */
export async function listLiveTitles(
  fs: Firestore,
  options: {
    adultEligible: boolean;
    limit?: number;
    viewerCountry?: string | null;
    includeCast?: boolean;
  },
): Promise<TitleSummary[]> {
  const rows = (await fs.query("contentAssets", {
    filters: [{ field: "contentStatus", op: "EQUAL", value: "published" }],
    limit: 500,
  })) as Doc[];
  const live = rows.filter((row) => {
    if (!isTitleVisibleToViewers(row)) return false;
    if (row["adultOnly"] === true && !options.adultEligible) return false;
    const country = (options.viewerCountry || "").toUpperCase();
    const regions = row["regionAvailability"];
    if (Array.isArray(regions)) {
      // Older titles stored a plain country list.
      if (
        country &&
        regions.length > 0 &&
        !regions.includes("*") &&
        !regions.map((r) => String(r).toUpperCase()).includes(country)
      )
        return false;
    } else if (!isAvailableInRegion(regions, country)) {
      return false;
    }
    return typeof row["channelId"] === "string" && row["channelId"].length > 0;
  });
  const channelIds = [...new Set(live.map((row) => String(row["channelId"])))];
  const channels = new Map<string, Doc | null>();
  await Promise.all(
    channelIds.map(async (id) => {
      channels.set(id, await fs.getDoc("channels/" + id).catch(() => null));
    }),
  );
  const visible = live.filter((row) => isPlaybackChannel(channels.get(String(row["channelId"]))));
  visible.sort((a, b) => {
    const af = a["featured"] === true ? 0 : 1;
    const bf = b["featured"] === true ? 0 : 1;
    if (af !== bf) return af - bf;
    if (af === 0) {
      const ar = Number(a["featureRank"] ?? 9999);
      const br = Number(b["featureRank"] ?? 9999);
      if (ar !== br) return ar - br;
    }
    return String(b["publishedAt"] ?? "").localeCompare(String(a["publishedAt"] ?? ""));
  });
  return visible.slice(0, options.limit ?? 200).map((row) => {
    const channel = channels.get(String(row["channelId"]));
    const title =
      channel?.["isSystemLibrary"] === true
        ? "BQ SQWAD TV"
        : String(channel?.["title"] ?? channel?.["name"] ?? "BQ SQWAD TV");
    return toTitleSummary(
      row,
      String(row.__id ?? row["assetId"] ?? ""),
      title,
      options.includeCast === true,
    );
  });
}

/** Plain-language processing state shown to owners, producers and reviewers. */
export type TitlePipelineState = {
  phase: "live" | "queued" | "processing" | "failed" | "waiting_for_storage" | "no_source" | "idle";
  stage: string | null;
  percent: number;
  message: string;
  errorCode: string | null;
  attempts: number;
  updatedAt: string | null;
};

const STAGE_LABELS: Record<string, string> = {
  queued: "Waiting for the video worker",
  download: "Fetching the uploaded file",
  encode: "Converting into a stream",
  upload: "Saving the stream",
  verify: "Final checks",
};

const ERROR_LABELS: Record<string, string> = {
  HLS_DESTINATION_MISSING: "No streaming storage is available to save the converted video.",
  HLS_DESTINATION_MISCONFIGURED: "The streaming storage location is not configured correctly.",
  STORAGE_POOL_EXHAUSTED: "All streaming storage is full.",
  STORAGE_CAPACITY_UNAVAILABLE:
    "No streaming storage location is ready to hold converted videos. Check Zillionaire → Storage.",
  STORAGE_DESTINATION_MISSING: "The storage holding the uploaded file is unavailable.",
  TRANSCODE_SOURCE_INVALID: "The uploaded file record is incomplete, so it can't be processed.",
  SOURCE_SIZE_INVALID: "The uploaded file size is missing or invalid.",
  SOURCE_DOWNLOAD_FAILED: "The worker couldn't download the uploaded file.",
  SOURCE_SIGNATURE_INVALID: "The uploaded file is not a valid video.",
  MEDIA_PROCESSING_FAILED: "The video couldn't be converted. Try a standard MP4 (H.264 + AAC).",
  MEDIA_PROCESSING_TIMEOUT: "Converting the video took too long.",
  WORKER_LEASE_EXPIRED: "The video worker stopped responding several times.",
  WORKER_PROCESSING_FAILED: "The video worker hit an error while converting.",
  WORKER_CLAIM_FAILED: "The video worker couldn't start this job.",
};

export function describePipelineError(code: unknown): string | null {
  if (typeof code !== "string" || !code) return null;
  return ERROR_LABELS[code] ?? "Processing stopped (" + code + ").";
}

export function titlePipelineState(asset: Doc, job: Doc | null): TitlePipelineState {
  const updatedAt =
    (typeof job?.["updatedAt"] === "string" ? job["updatedAt"] : null) ??
    (typeof asset["processingUpdatedAt"] === "string" ? asset["processingUpdatedAt"] : null);
  const attempts = typeof job?.["attempts"] === "number" ? job["attempts"] : 0;
  if (isTitleLive(asset) || (asset["status"] === "ready" && hasPlayableOutput(asset))) {
    return {
      phase: "live",
      stage: null,
      percent: 100,
      message: "Live",
      errorCode: null,
      attempts,
      updatedAt,
    };
  }
  const errorCode =
    (typeof job?.["lastErrorCode"] === "string" ? job["lastErrorCode"] : null) ??
    (typeof asset["transcodeErrorCode"] === "string" ? asset["transcodeErrorCode"] : null);
  const jobStatus = String(job?.["status"] ?? "");
  if (jobStatus === "failed" || asset["status"] === "transcode_failed") {
    return {
      phase: "failed",
      stage: null,
      percent: 0,
      message: describePipelineError(errorCode) ?? "Processing failed.",
      errorCode,
      attempts,
      updatedAt,
    };
  }
  if (jobStatus === "processing") {
    const stage = typeof job?.["stage"] === "string" ? job["stage"] : "download";
    const raw = Number(job?.["overallProgress"] ?? 0);
    const percent = Number.isFinite(raw) ? Math.max(1, Math.min(99, Math.round(raw))) : 1;
    return {
      phase: "processing",
      stage,
      percent,
      message: (STAGE_LABELS[stage] ?? "Processing") + " · " + percent + "%",
      errorCode: null,
      attempts,
      updatedAt,
    };
  }
  if (jobStatus === "queued") {
    const storageWait = job?.["workerStatus"] === "waiting_for_storage";
    return {
      phase: storageWait ? "waiting_for_storage" : "queued",
      stage: "queued",
      percent: 0,
      message: storageWait
        ? (describePipelineError(errorCode) ?? "Waiting for streaming storage.")
        : errorCode
          ? "Retrying soon: " + (describePipelineError(errorCode) ?? errorCode)
          : STAGE_LABELS["queued"]!,
      errorCode,
      attempts,
      updatedAt,
    };
  }
  const hasSource = Boolean(
    asset["sourceObjectKey"] || asset["sourcePath"] || asset["mediaStoragePath"],
  );
  return {
    phase: hasSource ? "idle" : "no_source",
    stage: null,
    percent: 0,
    message: hasSource ? "Not processed yet" : "No video file was found for this title.",
    errorCode,
    attempts,
    updatedAt,
  };
}

/**
 * Approved titles must never sit unprocessed. Finds approved titles that are not live yet,
 * publishes the ones that already have a stream, queues processing for the rest and starts the
 * video worker. Throttled so busy pages can call it freely.
 */
const RESCUE_INTERVAL_MS = 15 * 60_000;

export async function rescueApprovedTitles(
  fs: Firestore,
  options: { force?: boolean } = {},
): Promise<{ published: number; queued: number }> {
  const lockPath = "config/titlePipelineRescue";
  const nowMs = Date.now();
  if (!options.force) {
    const lock = await fs.getDoc(lockPath).catch(() => null);
    const last = typeof lock?.["lastRunAt"] === "string" ? Date.parse(lock["lastRunAt"]) : NaN;
    // Each run reads every approved title, so visitors trigger it at most every 15 minutes.
    // Approving a title runs it straight away (force), so new approvals are not delayed.
    if (Number.isFinite(last) && nowMs - last < RESCUE_INTERVAL_MS)
      return { published: 0, queued: 0 };
  }
  const nowIso = new Date(nowMs).toISOString();
  await fs.setDoc(lockPath, { lastRunAt: nowIso }, { merge: true }).catch(() => undefined);
  const approved = (await fs
    .query("contentAssets", {
      filters: [{ field: "approvalStatus", op: "EQUAL", value: "approved" }],
      limit: 300,
    })
    .catch(() => [])) as Doc[];
  let published = 0;
  let queued = 0;
  for (const asset of approved) {
    const assetId = String(asset.__id ?? asset["assetId"] ?? "");
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(assetId)) continue;
    if (asset["testOnly"] === true || asset["status"] === "deleted") continue;
    if (isTitleLive(asset)) continue;
    const mediaType = String(asset["mediaType"] ?? asset["type"] ?? "").toLowerCase();
    if (mediaType === "artwork" || mediaType === "poster") continue;
    try {
      let channelId = typeof asset["channelId"] === "string" ? asset["channelId"] : "";
      if (!channelId) {
        const producerUid = String(asset["producerUid"] || asset["ownerUid"] || "");
        if (!producerUid) continue;
        const from =
          asset["submittedFrom"] && typeof asset["submittedFrom"] === "object"
            ? (asset["submittedFrom"] as Record<string, unknown>)
            : {};
        channelId = await ensureProducerTitleChannel(
          fs,
          producerUid,
          String(from["producerName"] || asset["producerName"] || ""),
        );
        await fs.patchDoc("contentAssets/" + assetId, { channelId });
      }
      const progressive = progressivePlaybackFields(asset);
      if (hasPlayableOutput(asset) || progressive) {
        const liveAsset = { ...asset, ...(progressive ?? {}), status: "ready" };
        // Instant playback: still build HLS in the background for adaptive streaming.
        const background =
          progressive && asset["status"] !== "transcode_failed"
            ? await queueTranscodeForApprovedTitle(fs, assetId, liveAsset, channelId, nowIso)
            : null;
        await fs.patchDoc("contentAssets/" + assetId, {
          ...(background ?? {}),
          ...(progressive ?? {}),
          status: "ready",
          contentStatus: "published",
          published: true,
          publishedAt: typeof asset["publishedAt"] === "string" ? asset["publishedAt"] : nowIso,
          liveAt: nowIso,
          updatedAt: nowIso,
        });
        published += 1;
        if (background) queued += 1;
        continue;
      }
      if (asset["status"] === "transcode_failed") continue; // needs a manual retry
      const fields = await queueTranscodeForApprovedTitle(fs, assetId, asset, channelId, nowIso);
      if (fields) {
        await fs.patchDoc("contentAssets/" + assetId, { ...fields, updatedAt: nowIso });
        queued += 1;
      }
    } catch (error) {
      console.warn(
        "[title-rescue] Could not repair approved title",
        assetId,
        String(error).slice(0, 160),
      );
    }
  }
  // Always nudge the worker while approved titles are waiting, not only when new jobs appear.
  const waiting = approved.some((a) => !isTitleLive(a) && a["status"] !== "transcode_failed");
  if (waiting || queued > 0) {
    const { wakeModalVideoWorker } = await import("./modal-wake");
    await wakeModalVideoWorker(fs).catch(() => undefined);
  }
  return { published, queued };
}
