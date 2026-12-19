import { cachedConfigDoc } from "./config-cache";
import { ApiError, type Firestore } from "./firebase-admin";

export const DEFAULT_FLAGS = {
  producerChannelCreation: false,
  waitingRoom: true,
  maintenanceMode: false,
  signupsOpen: true,
  commentsOpen: true,
  newStreamGrants: true,
  adultChannels: false,
  liveTv: false,
  providerConsole: false,
  hlsEncryption: false,
  forYou: false,
  reminders: false,
  followedProducerReleaseNotifications: true,
  modalSpendGuard: true,
  deliveryProxyFallback: true,
  // Off by default: approved videos play straight from the uploaded file and the
  // browser prepares files during upload, so the Modal converter is not needed.
  serverVideoConversion: false,
} as const;

export type PlatformFlags = { -readonly [K in keyof typeof DEFAULT_FLAGS]: boolean };

export function normalizePlatformFlags(
  value: Record<string, unknown> | null | undefined,
): PlatformFlags {
  const flags: PlatformFlags = { ...DEFAULT_FLAGS };
  if (!value) return flags;
  for (const key of Object.keys(DEFAULT_FLAGS) as Array<keyof typeof DEFAULT_FLAGS>) {
    if (typeof value[key] === "boolean") flags[key] = value[key] as boolean;
  }
  return flags;
}

export async function getPlatformFlags(fs: Firestore): Promise<PlatformFlags> {
  return normalizePlatformFlags(await cachedConfigDoc(fs, "config/flags"));
}

export function publicFlags(flags: PlatformFlags) {
  return {
    waitingRoom: flags.waitingRoom,
    maintenanceMode: flags.maintenanceMode,
    signupsOpen: flags.signupsOpen,
    commentsOpen: flags.commentsOpen,
    newStreamGrants: flags.newStreamGrants,
    adultChannels: flags.adultChannels,
    liveTv: flags.liveTv,
    forYou: flags.forYou,
    reminders: flags.reminders,
  };
}

export function assertFeatureFlag(
  flags: PlatformFlags,
  key: keyof PlatformFlags,
  message?: string,
): void {
  if (!flags[key]) {
    throw new ApiError(
      403,
      "FEATURE_FLAG_DISABLED",
      message || `Feature flag '${key}' is currently disabled.`,
    );
  }
}

/**
 * Whether uploads are sent to the server-side video converter (Modal). Off unless the owner
 * turns it on in Feature Switches; when off, approved videos play their uploaded file directly.
 */
export async function isServerVideoConversionEnabled(fs: Firestore): Promise<boolean> {
  try {
    return (await getPlatformFlags(fs)).serverVideoConversion === true;
  } catch {
    return false;
  }
}
