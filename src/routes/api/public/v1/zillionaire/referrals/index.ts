import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import {
  REFERRAL_SETTINGS_PATH,
  getReferralSettings,
  referralSettingsSchema,
} from "@/lib/server/referrals";

const SAMPLE_LIMIT = 1000;

const updateSchema = z.object({
  action: z.literal("UPDATE_SETTINGS"),
  settings: referralSettingsSchema,
  reason: z.string().trim().min(3).max(500),
});

function maskEmail(email: unknown): string {
  if (typeof email !== "string" || !email.includes("@")) return "Viewer";
  const [name = "", domain = ""] = email.split("@");
  return `${name.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, name.length - 2)))}@${domain}`;
}

export const Route = createFileRoute("/api/public/v1/zillionaire/referrals/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "finance");

          const [settings, referrals, topProfiles] = await Promise.all([
            getReferralSettings(fs),
            fs.query("referrals", { limit: SAMPLE_LIMIT }),
            fs.query("referralProfiles", {
              orderByField: "referredCount",
              descending: true,
              limit: 10,
            }),
          ]);

          let pending = 0;
          let rewarded = 0;
          let paidReferrerMinor = 0;
          let paidRefereeMinor = 0;
          const referrers = new Set<string>();
          for (const referral of referrals) {
            referrers.add(String(referral["referrerUid"] ?? ""));
            if (referral["status"] === "rewarded") {
              rewarded += 1;
              paidReferrerMinor += Number(referral["referrerRewardMinor"] ?? 0) || 0;
              paidRefereeMinor += Number(referral["refereeRewardMinor"] ?? 0) || 0;
            } else if (referral["status"] === "pending") {
              pending += 1;
            }
          }

          const topReferrers = await Promise.all(
            topProfiles
              .filter((profile) => Number(profile["referredCount"] ?? 0) > 0)
              .map(async (profile) => {
                const account = await fs.getDoc(`users/${profile.__id}`);
                return {
                  uid: profile.__id,
                  label: maskEmail(account?.["email"]),
                  code: String(profile["code"] ?? ""),
                  invited: Number(profile["referredCount"] ?? 0),
                  rewarded: Number(profile["rewardedCount"] ?? 0),
                  earnedMinor: Number(profile["earnedMinor"] ?? 0),
                };
              }),
          );

          return Response.json(
            {
              settings,
              stats: {
                totalReferrals: referrals.length,
                pending,
                rewarded,
                activeReferrers: [...referrers].filter(Boolean).length,
                paidReferrerMinor,
                paidRefereeMinor,
                truncated: referrals.length >= SAMPLE_LIMIT,
              },
              topReferrers,
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "finance");
          const body = await parseBody(request, updateSchema);
          const before = await getReferralSettings(fs);
          await fs.setDoc(REFERRAL_SETTINGS_PATH, {
            ...body.settings,
            updatedAt: new Date().toISOString(),
            updatedBy: user.uid,
          });
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "referrals.settings_updated",
            targetType: "platform_settings",
            targetId: "referrals",
            reason: body.reason,
            metadata: { before, after: body.settings },
          });
          return Response.json({ success: true, settings: body.settings });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
