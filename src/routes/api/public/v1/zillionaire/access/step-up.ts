import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError } from "@/lib/server/firebase-admin";
import { errorBody, parseBody } from "@/lib/server/api";
import { requireViewer } from "@/lib/server/access";
import {
  checkLockout,
  createStepUpToken,
  getProgressiveDelayMs,
  isAccessPasswordConfigured,
  recordFailure,
  clearFailure,
  verifyPasswordConstantTime,
} from "@/lib/server/zillionaire-access";
import { decryptTotpSecret, hashRecoveryCode, verifyTotp } from "@/lib/server/zillionaire-totp";
import { writeAuditLog } from "@/lib/server/audit";

const schema = z.object({
  password: z.string().min(1).max(256),
  /** Required only once the owner has turned on an authenticator app. */
  code: z
    .string()
    .regex(/^\d{6}$/)
    .optional()
    .or(z.literal("").transform(() => undefined)),
  scope: z.enum([
    "wallet_adjust",
    "payment_reversal",
    "permanent_delete",
    "team_manage",
    "payout_settlement",
    "kyc_case_export",
  ]),
  reason: z.string().trim().min(3).max(500),
});
export const Route = createFileRoute("/api/public/v1/zillionaire/access/step-up")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const { user, fs, access } = await requireViewer(request);
          if (!access.isZillionaireOwner || user.emailVerified !== true)
            throw new ApiError(403, "OWNER_REQUIRED", "Verified owner access required.");
          const body = await parseBody(request, schema);
          if (!isAccessPasswordConfigured()) {
            throw new ApiError(
              503,
              "ZILLIONAIRE_PASSWORD_NOT_CONFIGURED",
              "The server cannot read the configured ZILLIONAIRE_ACCESS_PASSWORD secret.",
            );
          }
          const lockout = checkLockout(user.uid);
          if (lockout.locked)
            throw new ApiError(429, "ZILLIONAIRE_LOCKED_OUT", "Too many failed attempts.");
          if (!verifyPasswordConstantTime(body.password)) {
            const result = recordFailure(user.uid);
            await new Promise((resolve) =>
              setTimeout(resolve, getProgressiveDelayMs(result.attempts)),
            );
            throw new ApiError(
              result.locked ? 429 : 401,
              result.locked ? "ZILLIONAIRE_LOCKED_OUT" : "ZILLIONAIRE_PASSWORD_INVALID",
              result.locked
                ? "Too many failed owner verification attempts."
                : "The password did not match the configured ZILLIONAIRE_ACCESS_PASSWORD secret.",
            );
          }
          const mfa = await fs.getDoc(`zillionaireMfa/${user.uid}`);
          // Owners without an authenticator app confirm with the owner password alone (the same
          // check that opens the dashboard). Once an authenticator is on, its code is required.
          const mfaEnabled = mfa?.["enabled"] === true && typeof mfa["secret"] === "string";
          if (mfaEnabled && !body.code)
            throw new ApiError(
              400,
              "ZILLIONAIRE_AUTHENTICATOR_CODE_REQUIRED",
              "Enter the 6-digit code from your authenticator app.",
            );
          if (mfaEnabled && !verifyTotp(decryptTotpSecret(String(mfa["secret"])), body.code!)) {
            const result = recordFailure(user.uid);
            await new Promise((resolve) =>
              setTimeout(resolve, getProgressiveDelayMs(result.attempts)),
            );
            throw new ApiError(
              result.locked ? 429 : 401,
              result.locked ? "ZILLIONAIRE_LOCKED_OUT" : "ZILLIONAIRE_AUTHENTICATOR_INVALID",
              result.locked
                ? "Too many failed owner verification attempts."
                : "The password was accepted, but the authenticator code could not be verified.",
            );
          }
          clearFailure(user.uid);
          const grant = createStepUpToken(user.uid, body.scope);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "owner.step_up_granted",
            targetType: "owner_security",
            targetId: user.uid,
            reason: body.reason,
            metadata: {
              scope: body.scope,
              expiresAt: grant.expiresAt,
              method: mfaEnabled ? "password_and_authenticator" : "password_only",
            },
          });
          return Response.json({
            token: grant.token,
            scope: body.scope,
            expiresAt: grant.expiresAt,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
