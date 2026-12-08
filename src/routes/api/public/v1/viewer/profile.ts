import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import {
  ensureViewerUsername,
  isValidPublicUsername,
  normalizePublicUsername,
} from "@/lib/server/viewer-profile";
import { assignSystemUsername } from "@/lib/server/system-username";
import { writeAuditLog } from "@/lib/server/audit";

const updateSchema = z
  .object({
    displayName: z.string().trim().min(2).max(50).optional(),
    username: z.string().trim().min(3).max(30).optional(),
  })
  .strict();

export const Route = createFileRoute("/api/public/v1/viewer/profile")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const profile = await ensureViewerUsername(fs, user.uid);
          return Response.json({ profile }, { headers: { "cache-control": "no-store" } });
        } catch (error) {
          return errorBody(error);
        }
      },
      PUT: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, updateSchema);
          const fs = await Firestore.create();
          const current = await ensureViewerUsername(fs, user.uid);
          const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() };

          if (body.displayName !== undefined) updates["displayName"] = body.displayName;

          // The username follows the person's name automatically and is always unique.
          let autoUsername: string | null = null;
          if (body.displayName !== undefined && body.displayName !== current.displayName) {
            autoUsername = await assignSystemUsername(fs, {
              uid: user.uid,
              name: body.displayName,
              collection: "usernames",
              kind: "viewer",
              current: current.username,
              fallback:
                "viewer-" +
                (user.uid
                  .toLowerCase()
                  .replace(/[^a-z0-9]/g, "")
                  .slice(-8) || "member"),
            });
            if (autoUsername !== current.username) {
              updates["username"] = autoUsername;
              updates["usernameUpdatedAt"] = new Date().toISOString();
            }
          }

          if (body.username !== undefined) {
            const nextUsername = normalizePublicUsername(body.username);
            if (!isValidPublicUsername(nextUsername)) {
              throw new ApiError(
                400,
                "USERNAME_INVALID",
                "Use 3–30 lowercase letters, numbers, dots, underscores or hyphens. The first character must be a letter or number.",
              );
            }
            if (nextUsername !== current.username && nextUsername !== autoUsername) {
              // Usernames are assigned by BQ SQWAD TV and cannot be changed by viewers.
              throw new ApiError(
                403,
                "USERNAME_LOCKED",
                "Your username is assigned by BQ SQWAD TV and can't be changed.",
              );
            }
          }

          await fs.patchDoc("users/" + user.uid, updates);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "viewer.public_profile_updated",
            targetType: "viewer",
            targetId: user.uid,
            reason: "Viewer updated their public display name or username",
            metadata: {
              changedDisplayName: body.displayName !== undefined,
              changedUsername: Boolean(updates["username"]),
            },
          });
          const refreshed = await ensureViewerUsername(fs, user.uid);
          return Response.json({
            success: true,
            profile: {
              ...refreshed,
              displayName: body.displayName ?? refreshed.displayName,
            },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
