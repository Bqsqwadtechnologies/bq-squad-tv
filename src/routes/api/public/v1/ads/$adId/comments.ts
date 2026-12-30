import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { recordRiskSignal } from "@/lib/server/risk-engine";
import { getBlockedUids, withoutBlocked } from "@/lib/server/user-blocks";

const schema = z.object({ body: z.string().trim().min(2).max(500) });

/** Ad comments live with title comments so the same moderation queue reviews them. */
const commentKey = (adId: string) => "ad_" + adId;

async function activeAd(fs: Firestore, adId: string) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(adId))
    throw new ApiError(400, "AD_ID_INVALID", "The ad identifier is invalid.");
  const ad = await fs.getDoc("adCampaigns/" + adId);
  if (!ad || ad["status"] !== "ACTIVE")
    throw new ApiError(404, "AD_NOT_FOUND", "This advertisement is unavailable.");
  return ad;
}

export const Route = createFileRoute("/api/public/v1/ads/$adId/comments")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await activeAd(fs, params.adId);
          const [approved, mine] = await Promise.all([
            fs.query("contentComments", {
              filters: [
                { field: "assetId", op: "EQUAL", value: commentKey(params.adId) },
                { field: "status", op: "EQUAL", value: "APPROVED" },
              ],
              orderByField: "createdAt",
              descending: true,
              limit: 50,
            }),
            fs
              .query("contentComments", {
                filters: [
                  { field: "assetId", op: "EQUAL", value: commentKey(params.adId) },
                  { field: "authorUid", op: "EQUAL", value: user.uid },
                ],
                limit: 20,
              })
              .catch(() => []),
          ]);
          // Viewers see approved comments plus their own while they wait for review.
          const byId = new Map<string, Record<string, unknown> & { __id: string }>();
          for (const row of approved) byId.set(row.__id, row);
          for (const row of mine)
            if (row["status"] === "PENDING" || row["status"] === "FLAGGED_AUTO" || row["status"] === "SHADOW_BANNED")
              byId.set(row.__id, row);
          const blocked = await getBlockedUids(fs, user.uid);
          const rows = withoutBlocked([...byId.values()], blocked, (c) => c["authorUid"]).sort(
            (a, b) => String(b["createdAt"] ?? "").localeCompare(String(a["createdAt"] ?? "")),
          );
          return Response.json(
            rows.map((comment) => ({
              id: comment.__id,
              isMine: comment["authorUid"] === user.uid,
              pending: comment["status"] !== "APPROVED",
              body: comment["body"] ?? "",
              viewerNumber: comment["viewerNumber"] ?? "Viewer",
              createdAt: comment["createdAt"] ?? null,
            })),
          );
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request, params }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, schema);
          const text = Array.from(body.body)
            .filter((ch) => {
              const code = ch.charCodeAt(0);
              return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
            })
            .join("")
            .trim();
          if (text.length < 2)
            throw new ApiError(400, "COMMENT_INVALID", "The comment must contain readable text.");
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "ad-comment:" + user.uid, { limit: 10, windowMs: 60 * 60_000 });
          const ad = await activeAd(fs, params.adId);
          if (ad["commentsOpen"] === false)
            throw new ApiError(403, "COMMENTS_CLOSED", "Comments are turned off for this ad.");
          const profile = await fs.getDoc("users/" + user.uid);
          if (profile?.["banned"])
            throw new ApiError(403, "COMMENTER_BANNED", "Your account has been restricted from commenting.");
          const viewerNumber =
            typeof profile?.["userNumber"] === "string" && /^[0-9]{6,20}$/.test(profile["userNumber"])
              ? profile["userNumber"]
              : "Viewer";
          const keywords = await fs.getDoc("moderationConfig/keywords").catch(() => null);
          const blockedWords = Array.isArray(keywords?.["keywords"]) ? (keywords["keywords"] as string[]) : [];
          const lower = text.toLowerCase();
          const matched = blockedWords.filter((kw) => lower.includes(String(kw).toLowerCase().trim()));
          const status = profile?.["shadowBanned"]
            ? "SHADOW_BANNED"
            : matched.length > 0
              ? "FLAGGED_AUTO"
              : "PENDING";
          const commentId = crypto.randomUUID().replace(/-/g, "");
          const now = new Date().toISOString();
          await fs.setDoc(
            "contentComments/" + commentId,
            {
              assetId: commentKey(params.adId),
              targetType: "ad",
              adId: params.adId,
              adTitle: typeof ad["title"] === "string" ? ad["title"] : "",
              authorUid: user.uid,
              viewerNumber,
              body: text,
              status,
              flaggedKeywords: matched,
              createdAt: now,
              updatedAt: now,
            },
            { mustNotExist: true },
          );
          await recordRiskSignal(fs, user.uid, "comment_burst");
          return Response.json(
            { commentId, status, message: "Your comment was sent for review." },
            { status: 202 },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
