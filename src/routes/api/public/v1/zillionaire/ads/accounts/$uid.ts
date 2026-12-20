import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import {
  accountView,
  checkAdvertiserWebsite,
  type BusinessDetails,
} from "@/lib/server/ads-account";
import { AD_ACCOUNTS } from "@/lib/server/self-serve-ads";

const schema = z.object({
  action: z.enum(["check_website", "verify", "reject", "suspend", "reinstate"]),
  note: z.string().trim().max(500).optional().nullable(),
});

/** Check, verify, reject, suspend or reinstate one advertiser's ads account. */
export const Route = createFileRoute("/api/public/v1/zillionaire/ads/accounts/$uid")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requireZillionaireModule(fs, user, "ads");
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(params.uid)) {
            throw new ApiError(400, "AD_ACCOUNT_ID_INVALID", "The account identifier is invalid.");
          }
          const body = await parseBody(request, schema);
          const path = `${AD_ACCOUNTS}/${params.uid}`;
          const before = await fs.getDoc(path);
          if (!before)
            throw new ApiError(404, "AD_ACCOUNT_NOT_FOUND", "This ads account was not found.");
          const now = new Date().toISOString();
          const business = (before["business"] ?? null) as BusinessDetails | null;
          if (body.action === "check_website") {
            if (!business)
              throw new ApiError(
                409,
                "AD_BUSINESS_DETAILS_MISSING",
                "This account has no business details yet.",
              );
            const websiteCheck = await checkAdvertiserWebsite(
              business,
              String(before["verificationCode"] ?? ""),
            );
            await fs.patchDoc(path, { websiteCheck, updatedAt: now });
          } else {
            if ((body.action === "reject" || body.action === "suspend") && !body.note) {
              throw new ApiError(400, "AD_REVIEW_NOTE_REQUIRED", "Tell the advertiser why.");
            }
            if (body.action === "verify" && !business && before["kind"] !== "producer") {
              throw new ApiError(
                409,
                "AD_BUSINESS_DETAILS_MISSING",
                "This account has no business details to verify.",
              );
            }
            const status = {
              verify: "VERIFIED",
              reject: "REJECTED",
              suspend: "SUSPENDED",
              reinstate: "PENDING_VERIFICATION",
            }[body.action];
            await fs.patchDoc(path, {
              status,
              reviewNote: body.note ?? null,
              reviewedBy: user.uid,
              reviewedAt: now,
              ...(body.action === "verify" ? { verifiedAt: now } : {}),
              updatedAt: now,
            });
          }
          const after = await fs.getDoc(path);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            actorEmail: user.email,
            action: `ads.account.${body.action}`,
            targetType: "adAccount",
            targetId: params.uid,
            reason: body.note || `Ads account ${body.action}`,
            before: { status: before["status"] ?? null },
            after: { status: after?.["status"] ?? null },
          });
          return Response.json({ account: accountView(params.uid, after) });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
