/**
 * What an account has beyond viewing: an ads account, a producer console and/or a
 * provider console. Used by the Zillionaire account search so staff see it at once.
 */
import type { Firestore } from "@/lib/server/firebase-admin";
import { AD_ACCOUNTS } from "@/lib/server/self-serve-ads";

export type AccountConsoles = {
  ads: {
    status: string;
    balanceMinor: number;
    currency: string;
    businessName: string | null;
  } | null;
  producer: {
    verificationStatus: string;
    planStatus: string;
    earningsBalanceByCurrency: Record<string, number>;
  } | null;
  provider: {
    providerId: string;
    providerName: string | null;
    status: string;
  } | null;
};

const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v ? v : fallback);

export async function getAccountConsoles(fs: Firestore, uid: string): Promise<AccountConsoles> {
  const [ad, producer, providerRep] = await Promise.all([
    fs.getDoc(`${AD_ACCOUNTS}/${uid}`).catch(() => null),
    fs.getDoc("producers/" + uid).catch(() => null),
    fs.getDoc("providerUsers/" + uid).catch(() => null),
  ]);
  const providerId = str(providerRep?.["providerId"]);
  const provider = providerId ? await fs.getDoc("providers/" + providerId).catch(() => null) : null;
  const earnings =
    producer?.["earningsBalanceByCurrency"] &&
    typeof producer["earningsBalanceByCurrency"] === "object"
      ? Object.fromEntries(
          Object.entries(producer["earningsBalanceByCurrency"] as Record<string, unknown>).filter(
            (entry): entry is [string, number] => typeof entry[1] === "number",
          ),
        )
      : {};
  const business = ad?.["business"] as Record<string, unknown> | null | undefined;
  return {
    ads: ad
      ? {
          status: str(ad["status"], "PENDING_VERIFICATION"),
          balanceMinor: typeof ad["balanceMinor"] === "number" ? ad["balanceMinor"] : 0,
          currency: str(ad["currency"], "NGN"),
          businessName: str(business?.["businessName"]) || null,
        }
      : null,
    producer: producer
      ? {
          verificationStatus: str(producer["verificationStatus"], "NOT_SUBMITTED").toUpperCase(),
          planStatus: str(producer["planStatus"], "UNKNOWN").toUpperCase(),
          earningsBalanceByCurrency: earnings,
        }
      : null,
    provider: providerRep
      ? {
          providerId,
          providerName: str(provider?.["name"]) || str(provider?.["displayName"]) || null,
          status: str(providerRep["status"], "UNKNOWN").toUpperCase(),
        }
      : null,
  };
}
