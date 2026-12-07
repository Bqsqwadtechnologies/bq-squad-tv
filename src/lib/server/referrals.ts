import { z } from "zod";
import { ApiError, encodeFields, type Firestore, type FirestoreWrite } from "./firebase-admin";

/**
 * Viewer referral programme.
 *
 * - Every viewer gets one permanent code (`referralCodes/{CODE}` -> uid).
 * - A new viewer claims a code once, before their first top-up and within the claim window.
 * - Rewards are paid in wallet credit only after the referred viewer's first qualifying
 *   paid top-up, so creating fake accounts earns nothing.
 * - All collections are server-only (Firestore rules deny clients).
 */

export const REFERRAL_SETTINGS_PATH = "platformSettings/referrals";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
export const REFERRAL_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;

export const referralSettingsSchema = z.object({
  enabled: z.boolean(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  referrerRewardMinor: z.number().int().min(0).max(10_000_000),
  refereeRewardMinor: z.number().int().min(0).max(10_000_000),
  minFirstTopupMinor: z.number().int().min(0).max(1_000_000_000),
  maxRewardsPerReferrer: z.number().int().min(0).max(100_000),
  claimWindowDays: z.number().int().min(1).max(365),
});
export type ReferralSettings = z.infer<typeof referralSettingsSchema>;

export const DEFAULT_REFERRAL_SETTINGS: ReferralSettings = {
  enabled: true,
  currency: "NGN",
  referrerRewardMinor: 20_000, // ₦200
  refereeRewardMinor: 10_000, // ₦100
  minFirstTopupMinor: 50_000, // ₦500
  maxRewardsPerReferrer: 100,
  claimWindowDays: 14,
};

type Doc = Record<string, unknown>;

function int(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

export async function getReferralSettings(
  fs: Pick<Firestore, "getDoc">,
): Promise<ReferralSettings> {
  const stored = await fs.getDoc(REFERRAL_SETTINGS_PATH);
  const parsed = referralSettingsSchema.safeParse({
    ...DEFAULT_REFERRAL_SETTINGS,
    ...(stored ?? {}),
  });
  return parsed.success ? parsed.data : DEFAULT_REFERRAL_SETTINGS;
}

export function normalizeReferralCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase().replace(/[\s-]/g, "");
  return REFERRAL_CODE_PATTERN.test(code) ? code : null;
}

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  let code = "";
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code;
}

export interface ReferralProfile {
  code: string;
  referredCount: number;
  rewardedCount: number;
  earnedMinor: number;
}

function toProfile(doc: Doc): ReferralProfile {
  return {
    code: String(doc["code"] ?? ""),
    referredCount: int(doc["referredCount"]),
    rewardedCount: int(doc["rewardedCount"]),
    earnedMinor: int(doc["earnedMinor"]),
  };
}

/** Returns the viewer's permanent referral code, creating it on first use. */
export async function getOrCreateReferralProfile(
  fs: Pick<Firestore, "getDoc" | "transact" | "docName">,
  uid: string,
): Promise<ReferralProfile> {
  const profilePath = `referralProfiles/${uid}`;
  const existing = await fs.getDoc(profilePath);
  if (existing && typeof existing["code"] === "string" && existing["code"])
    return toProfile(existing);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = randomCode();
    const codePath = `referralCodes/${code}`;
    const result = await fs.transact<ReferralProfile | "taken">([codePath, profilePath], (docs) => {
      const [codeDoc, profileDoc] = docs;
      if (profileDoc && typeof profileDoc["code"] === "string" && profileDoc["code"]) {
        return { result: toProfile(profileDoc), writes: [] };
      }
      if (codeDoc) return { result: "taken", writes: [] };
      const now = new Date().toISOString();
      const profile = {
        uid,
        code,
        referredCount: 0,
        rewardedCount: 0,
        earnedMinor: 0,
        createdAt: now,
      };
      return {
        result: toProfile(profile),
        writes: [
          {
            update: {
              name: fs.docName(codePath),
              fields: encodeFields({ uid, code, createdAt: now }),
            },
            currentDocument: { exists: false },
          },
          {
            update: { name: fs.docName(profilePath), fields: encodeFields(profile) },
            currentDocument: { exists: false },
          },
        ],
      };
    });
    if (result !== "taken") return result;
  }
  throw new ApiError(
    503,
    "REFERRAL_CODE_UNAVAILABLE",
    "We couldn't create your invite code. Try again.",
  );
}

/** Link a newly joined viewer to the person who invited them. */
export async function claimReferral(
  fs: Pick<Firestore, "getDoc" | "transact" | "docName" | "query">,
  input: { uid: string; code: string; now?: Date },
): Promise<{ referrerUid: string }> {
  const now = input.now ?? new Date();
  const code = normalizeReferralCode(input.code);
  if (!code)
    throw new ApiError(400, "REFERRAL_CODE_INVALID", "That invite code doesn't look right.");
  const settings = await getReferralSettings(fs);
  if (!settings.enabled) {
    throw new ApiError(409, "REFERRALS_PAUSED", "The invite programme is paused right now.");
  }
  const profile = await fs.getDoc(`users/${input.uid}`);
  const joined = Date.parse(String(profile?.["createdAt"] ?? ""));
  if (Number.isFinite(joined) && now.getTime() - joined > settings.claimWindowDays * 86_400_000) {
    throw new ApiError(
      409,
      "REFERRAL_WINDOW_CLOSED",
      `Invite codes must be added within ${settings.claimWindowDays} days of joining.`,
    );
  }
  const priorTopups = await fs.query("ledger", {
    filters: [
      { field: "uid", op: "EQUAL", value: input.uid },
      { field: "kind", op: "EQUAL", value: "wallet_topup" },
    ],
    limit: 1,
  });
  if (priorTopups.length > 0) {
    throw new ApiError(
      409,
      "REFERRAL_AFTER_TOPUP",
      "Invite codes must be added before your first top-up.",
    );
  }

  const codePath = `referralCodes/${code}`;
  const referralPath = `referrals/${input.uid}`;
  return fs.transact([codePath, referralPath], (docs) => {
    const [codeDoc, referralDoc] = docs;
    const referrerUid = typeof codeDoc?.["uid"] === "string" ? codeDoc["uid"] : "";
    if (!referrerUid)
      throw new ApiError(404, "REFERRAL_CODE_NOT_FOUND", "We couldn't find that invite code.");
    if (referrerUid === input.uid) {
      throw new ApiError(400, "REFERRAL_SELF", "You can't use your own invite code.");
    }
    if (referralDoc) {
      throw new ApiError(409, "REFERRAL_ALREADY_CLAIMED", "You've already added an invite code.");
    }
    const iso = now.toISOString();
    return {
      result: { referrerUid },
      writes: [
        {
          update: {
            name: fs.docName(referralPath),
            fields: encodeFields({
              refereeUid: input.uid,
              referrerUid,
              code,
              status: "pending",
              createdAt: iso,
              updatedAt: iso,
            }),
          },
          currentDocument: { exists: false },
        },
        {
          transform: {
            document: fs.docName(`referralProfiles/${referrerUid}`),
            fieldTransforms: [{ fieldPath: "referredCount", increment: { integerValue: "1" } }],
          },
        },
      ],
    };
  });
}

export type ReferralRewardOutcome =
  "none" | "already_settled" | "paused" | "not_qualifying" | "rewarded";

/**
 * Pay referral rewards after a referred viewer's top-up is credited. Idempotent:
 * deterministic ledger IDs and the referral status guard against double payment.
 */
export async function rewardReferralAfterTopup(
  fs: Pick<Firestore, "getDoc" | "transact" | "docName">,
  input: { uid: string; creditMinor: number; walletCurrency: string; reference: string },
): Promise<ReferralRewardOutcome> {
  const referral = await fs.getDoc(`referrals/${input.uid}`);
  if (!referral) return "none";
  if (referral["status"] !== "pending") return "already_settled";
  const settings = await getReferralSettings(fs);
  if (!settings.enabled) return "paused";
  if (
    input.walletCurrency !== settings.currency ||
    input.creditMinor < settings.minFirstTopupMinor
  ) {
    return "not_qualifying";
  }
  const referrerUid = String(referral["referrerUid"] ?? "");
  if (!referrerUid || referrerUid === input.uid) return "none";

  const paths = [
    `referrals/${input.uid}`,
    `referralProfiles/${referrerUid}`,
    `wallets/${referrerUid}`,
    `wallets/${input.uid}`,
    `ledger/referral_${input.uid}_referrer`,
    `ledger/referral_${input.uid}_referee`,
    `users/${referrerUid}`,
  ];
  return fs.transact<ReferralRewardOutcome>(paths, (docs) => {
    const [
      ref,
      referrerProfile,
      referrerWallet,
      refereeWallet,
      referrerLedger,
      refereeLedger,
      referrerUser,
    ] = docs;
    if (!ref || ref["status"] !== "pending" || referrerLedger || refereeLedger) {
      return { result: "already_settled", writes: [] };
    }
    const now = new Date().toISOString();
    const writes: FirestoreWrite[] = [];

    const referrerActive = !referrerUser || (referrerUser["status"] ?? "ACTIVE") === "ACTIVE";
    const underCap = int(referrerProfile?.["rewardedCount"]) < settings.maxRewardsPerReferrer;
    const referrerCurrency =
      typeof referrerWallet?.["currency"] === "string"
        ? referrerWallet["currency"]
        : settings.currency;
    const payReferrer =
      settings.referrerRewardMinor > 0 &&
      referrerActive &&
      underCap &&
      referrerCurrency === settings.currency;
    const refereeCurrency =
      typeof refereeWallet?.["currency"] === "string"
        ? refereeWallet["currency"]
        : settings.currency;
    const payReferee = settings.refereeRewardMinor > 0 && refereeCurrency === settings.currency;

    const credit = (
      uid: string,
      wallet: Doc | null,
      amount: number,
      ledgerId: string,
      kind: string,
      description: string,
    ) => {
      const nextBalance = int(wallet?.["balanceMinor"]) + amount;
      writes.push({
        update: {
          name: fs.docName(`wallets/${uid}`),
          fields: encodeFields({
            balanceMinor: nextBalance,
            currency: settings.currency,
            updatedAt: now,
          }),
        },
        updateMask: { fieldPaths: ["balanceMinor", "currency", "updatedAt"] },
      });
      writes.push({
        update: {
          name: fs.docName(`ledger/${ledgerId}`),
          fields: encodeFields({
            uid,
            kind,
            description,
            amountMinor: amount,
            currency: settings.currency,
            reference: `referral_${input.uid}`,
            triggerReference: input.reference,
            provider: "referral",
            createdAt: now,
          }),
        },
        currentDocument: { exists: false },
      });
    };

    if (payReferrer) {
      credit(
        referrerUid,
        referrerWallet ?? null,
        settings.referrerRewardMinor,
        `referral_${input.uid}_referrer`,
        "referral_reward",
        "Reward for inviting a friend",
      );
      writes.push({
        transform: {
          document: fs.docName(`referralProfiles/${referrerUid}`),
          fieldTransforms: [
            { fieldPath: "rewardedCount", increment: { integerValue: "1" } },
            {
              fieldPath: "earnedMinor",
              increment: { integerValue: String(settings.referrerRewardMinor) },
            },
          ],
        },
      });
    }
    if (payReferee) {
      credit(
        input.uid,
        refereeWallet ?? null,
        settings.refereeRewardMinor,
        `referral_${input.uid}_referee`,
        "referral_welcome_bonus",
        "Welcome bonus for joining with an invite",
      );
    }
    writes.push({
      update: {
        name: fs.docName(`referrals/${input.uid}`),
        fields: encodeFields({
          status: "rewarded",
          rewardedAt: now,
          updatedAt: now,
          referrerRewardMinor: payReferrer ? settings.referrerRewardMinor : 0,
          refereeRewardMinor: payReferee ? settings.refereeRewardMinor : 0,
          currency: settings.currency,
          referrerSkippedReason: payReferrer
            ? null
            : !referrerActive
              ? "referrer_inactive"
              : !underCap
                ? "referrer_cap_reached"
                : referrerCurrency !== settings.currency
                  ? "currency_mismatch"
                  : "reward_disabled",
          triggerReference: input.reference,
        }),
      },
      updateMask: {
        fieldPaths: [
          "status",
          "rewardedAt",
          "updatedAt",
          "referrerRewardMinor",
          "refereeRewardMinor",
          "currency",
          "referrerSkippedReason",
          "triggerReference",
        ],
      },
    });
    return { result: "rewarded", writes };
  });
}

/** Never let a referral problem break a payment. */
export async function rewardReferralSafely(
  fs: Pick<Firestore, "getDoc" | "transact" | "docName">,
  input: { uid: string; creditMinor: number; walletCurrency: string; reference: string },
): Promise<ReferralRewardOutcome | "error"> {
  try {
    return await rewardReferralAfterTopup(fs, input);
  } catch (error) {
    console.error(
      "[referrals] reward failed",
      input.uid,
      error instanceof Error ? error.message : error,
    );
    return "error";
  }
}
