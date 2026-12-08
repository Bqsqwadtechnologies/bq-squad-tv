import { createFileRoute } from "@tanstack/react-router";
import { viewerCountryFor } from "@/lib/server/residency";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getUserProfile, requireAdultForContent, requireUser } from "@/lib/server/api";
import { toChannelSummary } from "../catalog/-shared";
import { isAvailableInRegion } from "@/lib/server/region-availability";
import { requireVerifiedViewer } from "@/lib/server/access";
import { assertAccountActive } from "@/lib/server/account-status";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import { isContentAllowedForKids } from "@/lib/server/kids-mode";
import {
  isCloudflareLiveChannel,
  refreshCloudflareLiveStatus,
  signStreamToken,
  signedHlsUrl,
} from "@/lib/server/cloudflare-stream";

type Doc = Record<string, unknown>;

async function resolveChannel(
  fs: Firestore,
  channelParam: string,
): Promise<{ channel: Doc | null; internalChannelId: string }> {
  let internalChannelId = channelParam;
  let channel = await fs.getDoc(`channels/${channelParam}`);
  if (!channel) {
    const slugDoc = await fs.getDoc(`channelSlugs/${channelParam.toLowerCase()}`);
    if (slugDoc && typeof slugDoc["channelId"] === "string") {
      internalChannelId = slugDoc["channelId"] as string;
      channel = await fs.getDoc(`channels/${internalChannelId}`);
    }
  }
  if (!channel) {
    const matches = await fs.query("channels", {
      filters: [{ field: "slug", op: "EQUAL", value: channelParam.toLowerCase() }],
      limit: 1,
    });
    if (matches.length > 0 && matches[0]) {
      channel = matches[0];
      internalChannelId = String(channel["__id"] || channel["id"] || "");
    }
  }
  return { channel, internalChannelId };
}

function liveSourceOf(channel: Doc): "cloudflare" | "external_hls" | null {
  if (isCloudflareLiveChannel(channel)) return "cloudflare";
  if (typeof channel["streamUrl"] === "string" && channel["streamUrl"].startsWith("https://")) {
    return "external_hls";
  }
  return null;
}

export const Route = createFileRoute("/api/public/v1/channels/$channelId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          let user = null;
          try {
            user = await requireUser(request);
          } catch {
            // Public unauthenticated preview allowed for non-adult broadcast feeds
          }

          const channelParam = params.channelId.trim();
          if (!/^[A-Za-z0-9_-]{1,80}$/.test(channelParam)) {
            throw new ApiError(400, "INVALID_REQUEST", "Invalid channel identifier.");
          }
          const fs = await Firestore.create();

          // Resolve channel: first check slug index, then direct ID, then query
          const { channel, internalChannelId } = await resolveChannel(fs, channelParam);
          if (channel) {
            const fresh = { ...channel, __id: internalChannelId };
            await refreshCloudflareLiveStatus(fs, [fresh]);
            Object.assign(channel, fresh);
          }

          const viewerCountry = await viewerCountryFor(fs, user?.uid, request);
          if (
            !channel ||
            channel["published"] !== true ||
            !isAvailableInRegion(channel["regionAvailability"], viewerCountry)
          ) {
            throw new ApiError(404, "CHANNEL_NOT_FOUND", "This channel does not exist.");
          }

          // Age, rights and publication checks run before any channel data is returned.
          if (channel["adultOnly"]) {
            if (!user) {
              throw new ApiError(
                401,
                "UNAUTHENTICATED",
                "Please sign in to verify your age for adult-only channels.",
              );
            }
            const profile = await getUserProfile(fs, user.uid);
            requireAdultForContent(profile, true);
          }

          const schedule = (
            await fs.query(`channels/${internalChannelId}/schedule`, {
              orderByField: "startsAt",
              limit: 50,
            })
          ).filter((programme) =>
            isAvailableInRegion(programme["regionAvailability"], viewerCountry),
          );
          const replays = (
            await fs.query(`channels/${internalChannelId}/replays`, {
              orderByField: "createdAt",
              descending: true,
              limit: 20,
            })
          ).filter((replay) => isAvailableInRegion(replay["regionAvailability"], viewerCountry));

          // Public channel representation strictly uses the slug, never internal CH- IDs.
          const publicSlug = (channel["slug"] as string) || internalChannelId;

          return Response.json({
            channel: {
              ...toChannelSummary({ ...channel, __id: publicSlug }),
              // Whether the player can request a stream for this channel at all.
              playable: liveSourceOf(channel) !== null,
              paid: channel["paid"] === true && Number(channel["ratePerMinuteMinor"] ?? 0) > 0,
            },
            schedule: schedule.map((programme) => ({
              id: programme.__id,
              title: typeof programme["title"] === "string" ? programme["title"] : "Programme",
              startsAt: typeof programme["startsAt"] === "string" ? programme["startsAt"] : "",
              endsAt: typeof programme["endsAt"] === "string" ? programme["endsAt"] : "",
              description:
                typeof programme["description"] === "string" ? programme["description"] : null,
            })),
            replays: replays.map((replay) =>
              toChannelSummary({ ...replay, __id: replay.__id, category: "Replay", isLive: false }),
            ),
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      /** Start watching a live channel: returns a short-lived, viewer-only HLS URL. */
      POST: async ({ request, params }) => {
        try {
          const channelParam = params.channelId.trim();
          if (!/^[A-Za-z0-9_-]{1,80}$/.test(channelParam)) {
            throw new ApiError(400, "INVALID_REQUEST", "Invalid channel identifier.");
          }
          const { user, fs } = await requireVerifiedViewer(request);
          await enforceRateLimit(fs, "live-play:" + user.uid, { limit: 20, windowMs: 60_000 });
          assertAccountActive(await fs.getDoc(`users/${user.uid}`));
          const profile = await getUserProfile(fs, user.uid);

          const { channel, internalChannelId } = await resolveChannel(fs, channelParam);
          const viewerCountry = await viewerCountryFor(fs, user.uid, request);
          if (
            !channel ||
            channel["published"] !== true ||
            String(channel["status"] ?? "").toUpperCase() === "SUSPENDED" ||
            channel["streamStatus"] === "SUSPENDED" ||
            !isAvailableInRegion(channel["regionAvailability"], viewerCountry)
          ) {
            throw new ApiError(404, "CHANNEL_NOT_FOUND", "This channel does not exist.");
          }
          if (channel["adultOnly"]) requireAdultForContent(profile, true);
          const rating = String(channel["ageRating"] ?? channel["contentRating"] ?? "");
          if (profile.kidsSafeMode && !isContentAllowedForKids(rating)) {
            throw new ApiError(
              403,
              "KIDS_MODE_RESTRICTED",
              "This channel is not available in Kids mode.",
            );
          }
          if (channel["paid"] === true && Number(channel["ratePerMinuteMinor"] ?? 0) > 0) {
            throw new ApiError(
              402,
              "LIVE_PAID_NOT_AVAILABLE",
              "Paid live channels are not open yet. Free live channels can be watched now.",
            );
          }

          const source = liveSourceOf(channel);
          if (source === "cloudflare") {
            const doc: Doc & { __id: string } = { ...channel, __id: internalChannelId };
            // Always ask Cloudflare when a viewer presses play.
            doc["liveCheckedAt"] = null;
            await refreshCloudflareLiveStatus(fs, [doc]);
            if (doc["isLive"] !== true) {
              throw new ApiError(
                409,
                "CHANNEL_OFFLINE",
                "This channel is not broadcasting right now. Check the schedule and come back.",
              );
            }
            const { token, expiresAt } = await signStreamToken(
              fs,
              String(channel["cloudflareLiveInputId"]),
            );
            return Response.json(
              { playbackUrl: signedHlsUrl(token), protocol: "hls", expiresAt, isLive: true },
              { headers: { "cache-control": "no-store" } },
            );
          }
          if (source === "external_hls") {
            if (channel["isLive"] !== true) {
              throw new ApiError(
                409,
                "CHANNEL_OFFLINE",
                "This channel is not broadcasting right now.",
              );
            }
            const failover =
              typeof channel["failoverStreamUrl"] === "string" &&
              channel["failoverStreamUrl"].startsWith("https://")
                ? channel["failoverStreamUrl"]
                : null;
            return Response.json(
              {
                playbackUrl: String(channel["streamUrl"]),
                protocol: channel["streamFormat"] === "mp4" ? "progressive" : "hls",
                failoverUrl: failover,
                expiresAt: null,
                isLive: true,
              },
              { headers: { "cache-control": "no-store" } },
            );
          }
          throw new ApiError(
            409,
            "CHANNEL_STREAM_NOT_CONFIGURED",
            "This channel has no live stream set up.",
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
