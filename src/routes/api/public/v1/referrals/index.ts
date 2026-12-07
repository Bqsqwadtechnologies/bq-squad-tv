import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { errorBody, parseBody } from "@/lib/server/api";
import { requireVerifiedViewer } from "@/lib/server/access";
import { assertAccountActive } from "@/lib/server/account-status";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  claimReferral,
  getOrCreateReferralProfile,
  getReferralSettings,
} from "@/lib/server/referrals";

const claimSchema = z.object({ code: z.string().trim().min(4).max(20) });

function inviteLink(request: Request, code: string): string {
  const origin = new URL(request.url).origin;
  return `${origin}/?ref=${encodeURIComponent(code)}`;
}

export const Route = createFileRoute("/api/public/v1/referrals/")({
  server: {
    handlers: {
      /** The viewer's own invite code, link, results and who invited them. */
      GET: async ({ request }) => {
        try {
          const { user, fs } = await requireVerifiedViewer(request);
          assertAccountActive(await fs.getDoc(`users/${user.uid}`));
          const [settings, profile, referredBy] = await Promise.all([
            getReferralSettings(fs),
            getOrCreateReferralProfile(fs, user.uid),
            fs.getDoc(`referrals/${user.uid}`),
          ]);
          return Response.json(
            {
              enabled: settings.enabled,
              code: profile.code,
              link: inviteLink(request, profile.code),
              stats: {
                invited: profile.referredCount,
                rewarded: profile.rewardedCount,
                earnedMinor: profile.earnedMinor,
              },
              rewards: {
                currency: settings.currency,
                referrerRewardMinor: settings.referrerRewardMinor,
                refereeRewardMinor: settings.refereeRewardMinor,
                minFirstTopupMinor: settings.minFirstTopupMinor,
                claimWindowDays: settings.claimWindowDays,
              },
              referredBy: referredBy
                ? {
                    status: String(referredBy["status"] ?? "pending"),
                    rewardMinor: Number(referredBy["refereeRewardMinor"] ?? 0),
                  }
                : null,
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
      /** Add the invite code of the person who referred this viewer. */
      POST: async ({ request }) => {
        try {
          const { user, fs } = await requireVerifiedViewer(request);
          await enforceRateLimit(fs, "referral-claim:" + user.uid, {
            limit: 10,
            windowMs: 60 * 60_000,
          });
          assertAccountActive(await fs.getDoc(`users/${user.uid}`));
          const { code } = await parseBody(request, claimSchema);
          await claimReferral(fs, { uid: user.uid, code });
          return Response.json(
            { success: true, status: "pending" },
            { status: 201, headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
