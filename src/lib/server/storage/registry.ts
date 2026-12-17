import { ApiError } from "../firebase-admin";

export type StorageProviderType = "lovable_storage" | "backblaze_b2";
export type DeliveryMode = "direct_signed" | "api_proxy";
export type StoragePurpose =
  | "source_media"
  | "hls_streaming"
  | "posters"
  | "thumbnails"
  | "downloads"
  | "temporary"
  | "backup"
  | "producer_verification";

export type StorageDestinationMetadata = {
  destinationId: string;
  providerType: StorageProviderType;
  accountAlias: string;
  secretPrefix: string;
  bucketName: string;
  region: string;
  purpose: StoragePurpose;
  softCapBytes: number;
  accountCapBytes?: number | null;
  dailyEgressCapBytes: number | null;
  priority: number;
  enabled: boolean;
  accountGroup: string;
  mode: "active" | "drain" | "retired";
  deliveryMode?: DeliveryMode;
  replicaOf: string | null;
  usageBytes?: number | null;
  usageSource?: "ledger" | "provider" | "provider_listing" | "manual" | null;
  usageCheckedAt?: string | null;
  egressMonthBytes?: number;
  egressAccountMonthBytes?: number;
  egressMonthKey?: string;
  egressDayBytes?: number;
  egressDayKey?: string;
  freeEgressBudgetBytes?: number | null;
  paidEgressEnabled?: boolean;
  egressBudgetSource?: string | null;
  egressBudgetCheckedAt?: string | null;
  egressBudgetSourceUrl?: string | null;
  egressLevel?: "normal" | "warn" | "throttle" | "blocked" | "paid";
  egressAlertAt?: string | null;
  healthStatus?: "healthy" | "degraded" | "misconfigured" | "unreachable" | "unknown";
  healthCheckedAt?: string | null;
  lastErrorCode?: string | null;
  createdAt?: string;
  updatedAt?: string;
  updatedBy?: string;
};

export type StorageDestinationConfiguration = {
  metadata: StorageDestinationMetadata;
  configurationStatus: "configured" | "misconfigured" | "disabled";
  missingSecretNames: string[];
  credentials?: {
    url?: string;
    serviceRoleKey?: string;
    keyId?: string;
    applicationKey?: string;
    bucketId?: string;
    endpoint?: string;
  };
};

const DESTINATION_ID = /^[a-z0-9][a-z0-9_-]{1,79}$/;
const SECRET_PREFIX = /^[A-Z][A-Z0-9_]{1,47}$/;
const BUCKET_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/;

const LOVABLE_BUNDLE_PREFIX = /^STORAGE_LOV_BUNDLE_\d{2,}$/;

function requiredSecretNames(destination: StorageDestinationMetadata): string[] {
  const prefix = destination.secretPrefix;
  if (destination.providerType === "lovable_storage" && LOVABLE_BUNDLE_PREFIX.test(prefix))
    return [prefix];
  return destination.providerType === "lovable_storage"
    ? [`${prefix}_URL`, `${prefix}_SERVICE_ROLE_KEY`]
    : [`${prefix}_KEY_ID`, `${prefix}_APP_KEY`, `${prefix}_BUCKET_ID`, `${prefix}_ENDPOINT`];
}

function validLovableUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

function resolveLovableBundle(
  raw: string,
  metadata: StorageDestinationMetadata,
): { url: string; serviceRoleKey: string } | null {
  if (raw.length > 256_000) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (Array.isArray(parsed["items"])) {
      const items = parsed["items"];
      if (items.length < 1 || items.length > 25) return null;
      const matches = items.filter((item): item is Record<string, unknown> =>
        Boolean(
          item &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          item["destinationId"] === metadata.destinationId &&
          item["bucket"] === metadata.bucketName,
        ),
      );
      if (matches.length !== 1) return null;
      const item = matches[0]!;
      if (
        !validLovableUrl(item["url"]) ||
        typeof item["serviceRoleKey"] !== "string" ||
        item["serviceRoleKey"].trim().length < 1
      )
        return null;
      return { url: item["url"], serviceRoleKey: item["serviceRoleKey"] };
    }
    const buckets = parsed["buckets"];
    if (
      !Array.isArray(buckets) ||
      buckets.length < 1 ||
      buckets.length > 500 ||
      buckets.some((bucket) => typeof bucket !== "string") ||
      new Set(buckets).size !== buckets.length ||
      !buckets.includes(metadata.bucketName) ||
      !validLovableUrl(parsed["url"]) ||
      typeof parsed["serviceRoleKey"] !== "string" ||
      parsed["serviceRoleKey"].trim().length < 1
    )
      return null;
    return { url: parsed["url"], serviceRoleKey: parsed["serviceRoleKey"] };
  } catch {
    return null;
  }
}

export function validateStorageDestinationMetadata(value: unknown): StorageDestinationMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(
      400,
      "STORAGE_DESTINATION_INVALID",
      "Storage destination metadata is invalid.",
    );
  }
  const input = value as Record<string, unknown>;
  const providerType = input["providerType"];
  const purpose = input["purpose"];
  const destinationId = input["destinationId"];
  const accountAlias = input["accountAlias"];
  const secretPrefix = input["secretPrefix"];
  const bucketName = input["bucketName"];
  const region = input["region"];
  const softCapBytes = input["softCapBytes"];
  const accountCapBytes = input["accountCapBytes"] ?? null;
  const dailyEgressCapBytes = input["dailyEgressCapBytes"] ?? null;
  const priority = input["priority"];
  const enabled = input["enabled"];
  const accountGroup =
    input["accountGroup"] ??
    (providerType === "lovable_storage"
      ? "lovable-default-workspace"
      : `b2:${String(secretPrefix ?? "")}`);
  const mode = input["mode"] ?? (enabled === true ? "active" : "retired");
  const deliveryMode = input["deliveryMode"] ?? "direct_signed";
  const replicaOf = input["replicaOf"] ?? null;
  const usageBytes = input["usageBytes"] ?? null;
  const usageSource = input["usageSource"] ?? null;
  const healthStatus = input["healthStatus"] ?? "unknown";
  const egressMonthBytes = input["egressMonthBytes"] ?? 0;
  const egressAccountMonthBytes = input["egressAccountMonthBytes"];
  const egressDayBytes = input["egressDayBytes"] ?? 0;
  const freeEgressBudgetBytes =
    input["freeEgressBudgetBytes"] ??
    (providerType === "lovable_storage" && typeof softCapBytes === "number" ? softCapBytes * 2 : 0);
  const egressBudgetSource = input["egressBudgetSource"] ?? null;
  const egressBudgetCheckedAt = input["egressBudgetCheckedAt"] ?? null;
  const egressBudgetSourceUrl = input["egressBudgetSourceUrl"] ?? null;
  const egressLevel =
    input["egressLevel"] === "paid" ? "blocked" : (input["egressLevel"] ?? "normal");
  const lastErrorCode = input["lastErrorCode"] ?? null;

  if (
    typeof destinationId !== "string" ||
    !DESTINATION_ID.test(destinationId) ||
    (providerType !== "lovable_storage" && providerType !== "backblaze_b2") ||
    typeof accountAlias !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9 _.-]{1,79}$/.test(accountAlias) ||
    typeof secretPrefix !== "string" ||
    !SECRET_PREFIX.test(secretPrefix) ||
    typeof bucketName !== "string" ||
    !BUCKET_NAME.test(bucketName) ||
    typeof region !== "string" ||
    !/^[A-Za-z0-9-]{1,80}$/.test(region) ||
    ![
      "source_media",
      "hls_streaming",
      "posters",
      "thumbnails",
      "downloads",
      "temporary",
      "backup",
      "producer_verification",
    ].includes(String(purpose)) ||
    typeof accountGroup !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9:_-]{1,99}$/.test(accountGroup) ||
    !["active", "drain", "retired"].includes(String(mode)) ||
    !["direct_signed", "api_proxy"].includes(String(deliveryMode)) ||
    (replicaOf !== null && (typeof replicaOf !== "string" || !DESTINATION_ID.test(replicaOf))) ||
    typeof softCapBytes !== "number" ||
    !Number.isSafeInteger(softCapBytes) ||
    softCapBytes < 1 ||
    (accountCapBytes !== null &&
      (typeof accountCapBytes !== "number" ||
        !Number.isSafeInteger(accountCapBytes) ||
        accountCapBytes < 1)) ||
    (dailyEgressCapBytes !== null &&
      (typeof dailyEgressCapBytes !== "number" ||
        !Number.isSafeInteger(dailyEgressCapBytes) ||
        dailyEgressCapBytes < 1)) ||
    typeof priority !== "number" ||
    !Number.isInteger(priority) ||
    priority < 0 ||
    priority > 10000 ||
    typeof enabled !== "boolean" ||
    (usageBytes !== null &&
      (typeof usageBytes !== "number" || !Number.isSafeInteger(usageBytes) || usageBytes < 0)) ||
    (usageSource !== null &&
      usageSource !== "ledger" &&
      usageSource !== "provider" &&
      usageSource !== "provider_listing" &&
      usageSource !== "manual") ||
    !["healthy", "degraded", "misconfigured", "unreachable", "unknown"].includes(
      String(healthStatus),
    ) ||
    typeof egressMonthBytes !== "number" ||
    !Number.isSafeInteger(egressMonthBytes) ||
    egressMonthBytes < 0 ||
    (egressAccountMonthBytes !== undefined &&
      (typeof egressAccountMonthBytes !== "number" ||
        !Number.isSafeInteger(egressAccountMonthBytes) ||
        egressAccountMonthBytes < 0)) ||
    typeof egressDayBytes !== "number" ||
    !Number.isSafeInteger(egressDayBytes) ||
    egressDayBytes < 0 ||
    (freeEgressBudgetBytes !== null &&
      (typeof freeEgressBudgetBytes !== "number" ||
        !Number.isSafeInteger(freeEgressBudgetBytes) ||
        freeEgressBudgetBytes < 0)) ||
    (egressBudgetSource !== null &&
      (typeof egressBudgetSource !== "string" || egressBudgetSource.length > 500)) ||
    (egressBudgetCheckedAt !== null &&
      (typeof egressBudgetCheckedAt !== "string" ||
        !Number.isFinite(Date.parse(egressBudgetCheckedAt)))) ||
    (egressBudgetSourceUrl !== null &&
      (typeof egressBudgetSourceUrl !== "string" || egressBudgetSourceUrl.length > 2048)) ||
    !["normal", "warn", "throttle", "blocked"].includes(String(egressLevel)) ||
    (lastErrorCode !== null &&
      (typeof lastErrorCode !== "string" || !/^[A-Z0-9_]{1,80}$/.test(lastErrorCode)))
  ) {
    throw new ApiError(
      400,
      "STORAGE_DESTINATION_INVALID",
      "One or more storage destination fields are invalid.",
    );
  }

  return {
    destinationId,
    providerType,
    accountAlias,
    secretPrefix,
    bucketName,
    region,
    purpose: purpose as StoragePurpose,
    softCapBytes,
    accountCapBytes: accountCapBytes as number | null,
    dailyEgressCapBytes: dailyEgressCapBytes as number | null,
    priority,
    enabled,
    accountGroup,
    mode: mode as "active" | "drain" | "retired",
    deliveryMode: deliveryMode as DeliveryMode,
    replicaOf: replicaOf as string | null,
    usageBytes: usageBytes as number | null,
    usageSource: usageSource as "ledger" | "provider" | "provider_listing" | "manual" | null,
    usageCheckedAt: typeof input["usageCheckedAt"] === "string" ? input["usageCheckedAt"] : null,
    egressMonthBytes,
    ...(typeof egressAccountMonthBytes === "number" ? { egressAccountMonthBytes } : {}),
    ...(typeof input["egressMonthKey"] === "string" && /^\d{4}-\d{2}$/.test(input["egressMonthKey"])
      ? { egressMonthKey: input["egressMonthKey"] }
      : {}),
    egressDayBytes,
    ...(typeof input["egressDayKey"] === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(input["egressDayKey"])
      ? { egressDayKey: input["egressDayKey"] }
      : {}),
    freeEgressBudgetBytes: freeEgressBudgetBytes as number | null,
    paidEgressEnabled: false,
    egressBudgetSource: egressBudgetSource as string | null,
    egressBudgetCheckedAt: egressBudgetCheckedAt as string | null,
    egressBudgetSourceUrl: egressBudgetSourceUrl as string | null,
    egressLevel: egressLevel as NonNullable<StorageDestinationMetadata["egressLevel"]>,
    egressAlertAt: typeof input["egressAlertAt"] === "string" ? input["egressAlertAt"] : null,
    healthStatus: healthStatus as NonNullable<StorageDestinationMetadata["healthStatus"]>,
    healthCheckedAt: typeof input["healthCheckedAt"] === "string" ? input["healthCheckedAt"] : null,
    lastErrorCode: lastErrorCode as string | null,
  };
}

/**
 * Resolve server-only credentials at request time. Only non-secret metadata is
 * stored in Firestore. Credential values are never returned by API handlers.
 */
/**
 * Backblaze shows the S3 endpoint without a scheme (for example `s3.us-east-005.backblazeb2.com`).
 * Accept both forms, trim whitespace and a trailing slash, and always return an https URL.
 */
export function normalizeBackblazeEndpoint(value: string | undefined | null): string {
  let endpoint = (value ?? "").trim();
  if (!endpoint) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(endpoint)) endpoint = "https://" + endpoint;
  return endpoint.replace(/\/+$/, "");
}

export function resolveStorageDestinationConfiguration(
  metadata: StorageDestinationMetadata,
  env: Record<string, string | undefined> = process.env,
): StorageDestinationConfiguration {
  // The project's own Lovable Cloud storage exposes its URL as VITE_SUPABASE_URL on some
  // deployments. Accept it for every destination that uses the default SUPABASE prefix,
  // not only the legacy buckets, so newly approved Lovable destinations play too.
  if (
    metadata.providerType === "lovable_storage" &&
    metadata.secretPrefix === "SUPABASE" &&
    !env["SUPABASE_URL"]?.trim() &&
    env["VITE_SUPABASE_URL"]?.trim()
  ) {
    env = { ...env, SUPABASE_URL: env["VITE_SUPABASE_URL"] };
  }
  if (!metadata.enabled) {
    return { metadata, configurationStatus: "disabled", missingSecretNames: [] };
  }

  const names = requiredSecretNames(metadata);
  const missingSecretNames = names.filter((name) => !env[name]?.trim());
  if (missingSecretNames.length > 0) {
    return { metadata, configurationStatus: "misconfigured", missingSecretNames };
  }

  if (metadata.providerType === "lovable_storage") {
    const isBundle = LOVABLE_BUNDLE_PREFIX.test(metadata.secretPrefix);
    const bundle = isBundle
      ? resolveLovableBundle(env[metadata.secretPrefix] ?? "", metadata)
      : null;
    const url = isBundle ? (bundle?.url ?? "") : (env[`${metadata.secretPrefix}_URL`] ?? "");
    const serviceRoleKey = isBundle
      ? (bundle?.serviceRoleKey ?? "")
      : (env[`${metadata.secretPrefix}_SERVICE_ROLE_KEY`] ?? "");
    if (!validLovableUrl(url) || !serviceRoleKey.trim()) {
      return {
        metadata,
        configurationStatus: "misconfigured",
        missingSecretNames: isBundle
          ? [metadata.secretPrefix]
          : ["VALID_HTTPS_STORAGE_URL_AND_SERVICE_ROLE_KEY"],
      };
    }
    return {
      metadata,
      configurationStatus: "configured",
      missingSecretNames: [],
      credentials: { url, serviceRoleKey },
    };
  }

  const endpoint = normalizeBackblazeEndpoint(env[`${metadata.secretPrefix}_ENDPOINT`]);
  try {
    const parsed = new URL(endpoint);
    if (
      parsed.protocol !== "https:" ||
      !/^s3\.[a-z0-9-]+\.backblazeb2\.com$/i.test(parsed.hostname) ||
      parsed.username ||
      parsed.password
    )
      throw new Error("invalid");
  } catch {
    return {
      metadata,
      configurationStatus: "misconfigured",
      missingSecretNames: ["VALID_BACKBLAZE_HTTPS_ENDPOINT"],
    };
  }

  return {
    metadata,
    configurationStatus: "configured",
    missingSecretNames: [],
    credentials: {
      keyId: env[`${metadata.secretPrefix}_KEY_ID`] ?? "",
      applicationKey: env[`${metadata.secretPrefix}_APP_KEY`] ?? "",
      bucketId: env[`${metadata.secretPrefix}_BUCKET_ID`] ?? "",
      endpoint,
    },
  };
}

/**
 * Whether an approved storage destination may serve playback (video, posters, thumbnails).
 * Any enabled, configured destination that is not retired and not known to be broken can
 * serve: "healthy", "degraded" and "unknown" (approved but not yet health-checked) all play.
 * Draining destinations still serve the titles already stored on them.
 */
export function isPlayableStorageDestination(
  configuration: StorageDestinationConfiguration,
): boolean {
  const metadata = configuration.metadata;
  return (
    configuration.configurationStatus === "configured" &&
    metadata.enabled &&
    metadata.mode !== "retired" &&
    metadata.healthStatus !== "unreachable" &&
    metadata.healthStatus !== "misconfigured" &&
    metadata.paidEgressEnabled !== true
  );
}

export function isStorageDestinationEligible(
  destination: StorageDestinationConfiguration,
  purpose: StoragePurpose,
  incomingBytes = 0,
  reportedUsageBytes: number | null = null,
): boolean {
  if (
    destination.configurationStatus !== "configured" ||
    !destination.metadata.enabled ||
    destination.metadata.mode !== "active" ||
    destination.metadata.purpose !== purpose ||
    !Number.isSafeInteger(incomingBytes) ||
    incomingBytes < 0
  )
    return false;

  // A newly registered destination has no provider usage reading yet. Treat it as empty until
  // the first usage poll so new buckets can take uploads straight away.
  const effectiveUsage =
    reportedUsageBytes !== null &&
    Number.isSafeInteger(reportedUsageBytes) &&
    reportedUsageBytes >= 0
      ? reportedUsageBytes
      : 0;
  return effectiveUsage <= destination.metadata.softCapBytes - incomingBytes;
}

export function redactStorageDestination(destination: StorageDestinationConfiguration) {
  return {
    ...destination.metadata,
    configurationStatus: destination.configurationStatus,
    missingSecretNames: destination.missingSecretNames,
  };
}
