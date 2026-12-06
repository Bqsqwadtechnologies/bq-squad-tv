// Published titles: what viewers can browse, search and watch once a reviewer approves them.
import type { Firestore } from "./firebase-admin";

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

/** A browser-playable output exists for this title. */
export function hasPlayableOutput(asset: Doc): boolean {
  const path = asset["storagePath"];
  if (typeof path !== "string") return false;
  const lower = path.toLowerCase();
  if (!(lower.endsWith(".m3u8") || lower.endsWith(".mp4"))) return false;
  return asset["transcodeJobStatus"] === "completed" || typeof asset["hlsManifestKey"] === "string";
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
  if (hasPlayableOutput(asset) || isProcessing(asset)) return null;
  const sourceKey =
    (typeof asset["sourceObjectKey"] === "string" && asset["sourceObjectKey"]) ||
    (typeof asset["sourcePath"] === "string" && asset["sourcePath"]) ||
    (typeof asset["mediaStoragePath"] === "string" && asset["mediaStoragePath"]) ||
    null;
  if (!sourceKey) return null;
  const jobPath = "videoTranscodeJobs/" + assetId;
  const existingJob = await fs.getDoc(jobPath);
  if (existingJob && ["queued", "processing"].includes(String(existingJob["status"]))) return null;
  if (existingJob && existingJob["status"] === "completed") return null;
  const sourceDestinationId =
    (typeof asset["sourceDestinationId"] === "string" && asset["sourceDestinationId"]) ||
    (typeof asset["mediaSourceDestinationId"] === "string" && asset["mediaSourceDestinationId"]) ||
    null;
  const sourceBucket =
    (typeof asset["sourceBucket"] === "string" && asset["sourceBucket"]) ||
    (typeof asset["mediaSourceBucket"] === "string" && asset["mediaSourceBucket"]) ||
    "bq-sqwad-source-media";
  const sizeBytes =
    typeof asset["actualSizeBytes"] === "number"
      ? asset["actualSizeBytes"]
      : typeof asset["declaredSizeBytes"] === "number"
        ? asset["declaredSizeBytes"]
        : 0;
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
    attempts: existingJob ? Number(existingJob["attempts"] ?? 0) : 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  return {
    status: "uploaded_pending_transcode",
    transcodeJobStatus: "queued",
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
  pricingMode: "free" | "per_minute";
  publishedAt: string | null;
};

export function toTitleSummary(asset: Doc, id: string, channelTitle: string): TitleSummary {
  return {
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
    pricingMode: asset["pricingMode"] === "per_minute" ? "per_minute" : "free",
    publishedAt: typeof asset["publishedAt"] === "string" ? asset["publishedAt"] : null,
  };
}

/** Every live title a viewer may see, featured first, then newest. */
export async function listLiveTitles(
  fs: Firestore,
  options: { adultEligible: boolean; limit?: number; viewerCountry?: string | null },
): Promise<TitleSummary[]> {
  const rows = (await fs.query("contentAssets", {
    filters: [{ field: "contentStatus", op: "EQUAL", value: "published" }],
    limit: 500,
  })) as Doc[];
  const live = rows.filter((row) => {
    if (!isTitleLive(row)) return false;
    if (row["adultOnly"] === true && !options.adultEligible) return false;
    const country = (options.viewerCountry || "").toUpperCase();
    const regions = row["regionAvailability"];
    if (country && Array.isArray(regions) && regions.length > 0 && !regions.includes("*")) {
      if (!regions.map((r) => String(r).toUpperCase()).includes(country)) return false;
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
    return toTitleSummary(row, String(row.__id ?? row["assetId"] ?? ""), title);
  });
}
