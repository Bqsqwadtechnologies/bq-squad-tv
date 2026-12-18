import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { resolvePlatformAccess } from "@/lib/server/roles";
import {
  getFakeScanSettings,
  runKycFakeScan,
  updateFakeScanSettings,
} from "@/lib/server/kyc/fake-scan";

const scanSchema = z.object({
  uid: z.string().min(1).max(128),
  /** When true, a clear-cut fake is rejected and sent back to the applicant with the reason. */
  rejectIfFake: z.boolean().optional(),
});

const settingsSchema = z.object({
  autoScanOnSubmit: z.boolean().optional(),
  autoRejectLikelyFake: z.boolean().optional(),
});

async function requireKycReviewer(request: Request) {
  const user = await requireUser(request);
  const fs = await Firestore.create();
  const access = await resolvePlatformAccess(
    fs,
    user.uid,
    user.email,
    user.customClaims,
    user.emailVerified === true,
  );
  const allowed =
    access.isZillionaireOwner ||
    access.zillionaireModules.some((m) => ["security", "compliance", "finance"].includes(m));
  if (!allowed) {
    throw new ApiError(403, "FORBIDDEN", "Only compliance and platform owners can scan KYC.");
  }
  return { user, fs, isOwner: access.isZillionaireOwner };
}

export const Route = createFileRoute("/api/public/v1/zillionaire/kyc/fake-scan")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { fs } = await requireKycReviewer(request);
          const settings = await getFakeScanSettings(fs);
          return Response.json(
            { ok: true, settings },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },

      /** "Scan for fake" button: scans one applicant now. */
      POST: async ({ request }) => {
        try {
          const { user, fs } = await requireKycReviewer(request);
          const body = await parseBody(request, scanSchema);
          const result = await runKycFakeScan(fs, {
            uid: body.uid,
            trigger: "manual",
            actorUid: user.uid,
            autoReject: body.rejectIfFake ?? true,
          });
          if (!result) {
            throw new ApiError(404, "PROFILE_NOT_FOUND", "KYC profile not found.");
          }
          return Response.json({ ok: true, result });
        } catch (error) {
          return errorBody(error);
        }
      },

      /** Turn automatic scanning / automatic rejection on or off. */
      PATCH: async ({ request }) => {
        try {
          const { user, fs, isOwner } = await requireKycReviewer(request);
          if (!isOwner) {
            throw new ApiError(
              403,
              "FORBIDDEN",
              "Only the platform owner can change these settings.",
            );
          }
          const body = await parseBody(request, settingsSchema);
          const settings = await updateFakeScanSettings(
            fs,
            {
              ...(body.autoScanOnSubmit !== undefined
                ? { autoScanOnSubmit: body.autoScanOnSubmit }
                : {}),
              ...(body.autoRejectLikelyFake !== undefined
                ? { autoRejectLikelyFake: body.autoRejectLikelyFake }
                : {}),
            },
            { uid: user.uid, ...(user.email ? { email: user.email } : {}) },
          );
          return Response.json({ ok: true, settings });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
