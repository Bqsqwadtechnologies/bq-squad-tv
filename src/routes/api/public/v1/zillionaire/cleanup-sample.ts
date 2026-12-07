import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import crypto from "crypto";
import { Firestore, ApiError } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requireZillionaireModule } from "@/lib/server/roles";
import { requireStepUp } from "@/lib/server/zillionaire-access";
import { rebuildStoragePoolIndex } from "@/lib/server/storage/pool-index";
import { deleteChannelSchedule } from "@/lib/server/channel-schedule";
import { purgeTitleStorage } from "@/lib/server/storage/title-purge";

const bodySchema = z.object({
  dryRun: z.boolean().default(true),
  scope: z
    .enum(["fake_live_streams", "all_sample_content", "all_titles"])
    .default("all_sample_content"),
  confirmation: z.string().optional(),
  /** all_titles only: titles to keep. Everything else is deleted. */
  keepAssetIds: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/))
    .max(500)
    .default([]),
  reason: z.string().trim().min(5).max(1000).optional(),
  /** all_titles only: also delete every channel (live TV and producer channels) and its schedule. */
  includeChannels: z.boolean().default(false),
});

type SampleItem = {
  collection: string;
  id: string;
  title: string;
  reason: string;
  sizeBytes?: number;
};

function normalizedTestTitle(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, " ") : "";
}

function isExplicitTestTitle(value: unknown, allowed: string[]): boolean {
  return allowed.includes(normalizedTestTitle(value));
}

function isKnownPlaceholderStream(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host.endsWith(".test") ||
      host === "example.com" ||
      host.endsWith(".example.com") ||
      host.endsWith(".invalid") ||
      path.split("/").some((part) => part === "demo" || part === "sample" || part === "test") ||
      /(?:demo|sample|test)[-_]?stream/.test(host)
    );
  } catch {
    return false;
  }
}
export const Route = createFileRoute("/api/public/v1/zillionaire/cleanup-sample")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const body = await parseBody(request, bodySchema);
          const fs = await Firestore.create();

          const access = await requireZillionaireModule(fs, user, "system");
          if (!access.isZillionaireOwner) {
            throw new ApiError(
              403,
              "OWNER_ONLY",
              "Only the platform owner can inspect or clean up sample content.",
            );
          }

          if (body.scope === "all_titles") {
            return await purgeAllTitles(fs, request, user.uid, body);
          }

          if (!body.dryRun) {
            requireStepUp(request, user.uid, "permanent_delete");
            if (body.confirmation !== "DELETE_SAMPLE_CONTENT") {
              throw new ApiError(
                400,
                "INVALID_CONFIRMATION",
                "Typed confirmation must match DELETE_SAMPLE_CONTENT exactly.",
              );
            }
            if (!body.reason || body.reason.trim().length < 5) {
              throw new ApiError(
                400,
                "REASON_REQUIRED",
                "A mandatory reason of at least 5 characters is required for permanent deletion.",
              );
            }
          }

          const sampleItems: SampleItem[] = [];
          let estimatedBytesFreed = 0;

          // 1. Channels
          const channels = await fs.query("channels", { limit: 500 }).catch(() => []);
          const channelsToDelete: string[] = [];
          const assetsToDelete: string[] = [];
          const seriesToDelete: string[] = [];
          const episodesToDelete: string[] = [];
          const storageDestinationsToDelete: string[] = [];
          const storageObjectsToDelete: string[] = [];
          const epgProgrammesToDelete: string[] = [];
          const channelProgrammesToDelete: Array<{ channelId: string; programmeId: string }> = [];
          for (const ch of channels) {
            const id = ch.__id;
            const title = String(ch["name"] || ch["title"] || "");
            const hasPlaceholderStream =
              isKnownPlaceholderStream(ch["streamUrl"]) ||
              isKnownPlaceholderStream(ch["failoverStreamUrl"]);
            const isSeededChannel =
              id.startsWith("demo") ||
              id.startsWith("sample-") ||
              id.startsWith("test-") ||
              id.startsWith("test_") ||
              ch["isDemo"] === true ||
              ch["isSample"] === true ||
              ch["seed"] === true ||
              ch["isSeeded"] === true ||
              /demo channel|bq sqwad sports hd/i.test(title) ||
              isExplicitTestTitle(title, ["test channel", "test live stream"]);
            const isLiveRecord =
              ch["deliveryMode"] === "live_hls" ||
              ch["channelType"] === "live" ||
              ch["channelType"] === "live_tv" ||
              Boolean(ch["streamUrl"]) ||
              Boolean(ch["failoverStreamUrl"]);
            const isDemo =
              body.scope === "fake_live_streams"
                ? hasPlaceholderStream || (isSeededChannel && isLiveRecord)
                : isSeededChannel || hasPlaceholderStream;

            if (isDemo) {
              channelsToDelete.push(id);
              sampleItems.push({
                collection: "channels",
                id,
                title: title || id,
                reason:
                  isKnownPlaceholderStream(ch["streamUrl"]) ||
                  isKnownPlaceholderStream(ch["failoverStreamUrl"])
                    ? "Known placeholder/test live-stream URL"
                    : "Demo/seeded channel fixture",
              });
            }
          }

          if (body.scope === "all_sample_content") {
            // Remove explicitly named test programmes regardless of whether they are already live, upcoming, or scheduled for a future date.
            const epgProgrammes = await fs.query("epgSchedule", { limit: 1000 }).catch(() => []);
            for (const programme of epgProgrammes) {
              const title = programme["title"] ?? programme["programmeTitle"] ?? programme["name"];
              if (
                isExplicitTestTitle(title, ["test program", "test programme"]) ||
                programme.__id.startsWith("test-") ||
                programme.__id.startsWith("test_")
              ) {
                epgProgrammesToDelete.push(programme.__id);
                sampleItems.push({
                  collection: "epgSchedule",
                  id: programme.__id,
                  title: String(title ?? programme.__id),
                  reason: "Explicit test programme in the EPG (date/status independent)",
                });
              }
            }
            // Remove test programmes in each channel schedule and keep the reservation index consistent.
            for (const channel of channels) {
              const channelId = channel.__id;
              const programmes = await fs
                .query("channels/" + channelId + "/schedule", { limit: 300 })
                .catch(() => []);
              for (const programme of programmes) {
                const title = programme["title"] ?? programme["name"];
                if (
                  isExplicitTestTitle(title, ["test program", "test programme"]) ||
                  programme.__id.startsWith("test-") ||
                  programme.__id.startsWith("test_")
                ) {
                  channelProgrammesToDelete.push({ channelId, programmeId: programme.__id });
                  sampleItems.push({
                    collection: "channels/" + channelId + "/schedule",
                    id: programme.__id,
                    title: String(title ?? programme.__id),
                    reason:
                      "Explicit test programme in the channel schedule (date/status independent)",
                  });
                }
              }
            }
            // 2. Content Assets
            const contentAssets = await fs.query("contentAssets", { limit: 500 }).catch(() => []);
            for (const asset of contentAssets) {
              const id = asset.__id;
              const title = String(asset["title"] || asset["name"] || "");
              const uploaderUid = String(asset["uploaderUid"] || "");
              const size = Number(asset["sizeBytes"] || asset["fileSize"] || 0);

              const isSample =
                id.startsWith("demo") ||
                id.startsWith("sample-") ||
                id.startsWith("test-") ||
                id.startsWith("test_") ||
                asset["isDemo"] === true ||
                asset["isSample"] === true ||
                asset["seed"] === true ||
                asset["isSeeded"] === true ||
                uploaderUid === "system_seed" ||
                isExplicitTestTitle(title, ["test movie", "test live stream"]) ||
                (/lagos nights|abidjan hustle|golden savannah|super eagles: african kings/i.test(
                  title,
                ) &&
                  (uploaderUid === "system" || !uploaderUid));

              if (isSample) {
                assetsToDelete.push(id);
                const bytes = size > 0 ? size : 52_428_800; // estimated 50MB default
                estimatedBytesFreed += bytes;
                sampleItems.push({
                  collection: "contentAssets",
                  id,
                  title: title || id,
                  reason: "Sample media fixture without authentic uploader",
                  sizeBytes: bytes,
                });
              }
            }

            // 3. Series
            const series = await fs.query("series", { limit: 500 }).catch(() => []);
            for (const s of series) {
              const id = s.__id;
              const title = String(s["title"] || s["name"] || "");
              const isSample =
                id.startsWith("demo") ||
                id.startsWith("sample-") ||
                s["isDemo"] === true ||
                s["seed"] === true ||
                s["isSample"] === true;
              if (isSample) {
                seriesToDelete.push(id);
                sampleItems.push({
                  collection: "series",
                  id,
                  title: title || id,
                  reason: "Sample series fixture",
                });
              }
            }

            // 4. Episodes
            const episodes = await fs.query("episodes", { limit: 500 }).catch(() => []);
            for (const ep of episodes) {
              const id = ep.__id;
              const title = String(ep["title"] || ep["name"] || "");
              const isSample =
                id.startsWith("demo") ||
                id.startsWith("sample-") ||
                ep["isDemo"] === true ||
                ep["seed"] === true ||
                ep["isSample"] === true;
              if (isSample) {
                episodesToDelete.push(id);
                sampleItems.push({
                  collection: "episodes",
                  id,
                  title: title || id,
                  reason: "Sample episode fixture",
                });
              }
            }

            // 5. Storage Destinations
            const destinations = await fs
              .query("storageDestinations", { limit: 500 })
              .catch(() => []);
            for (const dest of destinations) {
              const id = dest.__id;
              const isSample =
                id.startsWith("demo") ||
                id.startsWith("sample-") ||
                dest["isDemo"] === true ||
                dest["seed"] === true;
              if (isSample) {
                storageDestinationsToDelete.push(id);
                sampleItems.push({
                  collection: "storageDestinations",
                  id,
                  title: String(dest["accountAlias"] || id),
                  reason: "Seeded mock storage destination",
                });
              }
            }

            // 6. Storage Objects
            const storageObjects = await fs.query("storageObjects", { limit: 500 }).catch(() => []);
            for (const obj of storageObjects) {
              const id = obj.__id;
              const size = Number(obj["sizeBytes"] || obj["contentLength"] || 0);
              const isSample =
                id.startsWith("demo") ||
                id.startsWith("sample-") ||
                obj["isDemo"] === true ||
                obj["seed"] === true ||
                obj["isSample"] === true;
              if (isSample) {
                storageObjectsToDelete.push(id);
                if (size > 0) estimatedBytesFreed += size;
                sampleItems.push({
                  collection: "storageObjects",
                  id,
                  title: String(obj["path"] || id),
                  reason: "Sample storage artifact",
                  sizeBytes: size,
                });
              }
            }
          }

          const totalRecordsFound =
            channelsToDelete.length +
            assetsToDelete.length +
            seriesToDelete.length +
            episodesToDelete.length +
            storageDestinationsToDelete.length +
            storageObjectsToDelete.length +
            epgProgrammesToDelete.length +
            channelProgrammesToDelete.length;

          if (body.dryRun) {
            return Response.json({
              dryRun: true,
              totalRecordsFound,
              channelsFound: channelsToDelete.length,
              contentAssetsFound: assetsToDelete.length,
              seriesFound: seriesToDelete.length,
              episodesFound: episodesToDelete.length,
              storageDestinationsFound: storageDestinationsToDelete.length,
              storageObjectsFound: storageObjectsToDelete.length,
              epgProgrammesFound: epgProgrammesToDelete.length,
              channelProgrammesFound: channelProgrammesToDelete.length,
              estimatedBytesFreed,
              sampleItems,
            });
          }

          // Execute deletion
          for (const id of channelsToDelete) {
            await fs.deleteDoc(`channels/${id}`).catch(() => {});
          }
          for (const id of assetsToDelete) {
            await fs.deleteDoc(`contentAssets/${id}`).catch(() => {});
          }
          for (const id of seriesToDelete) {
            await fs.deleteDoc(`series/${id}`).catch(() => {});
          }
          for (const id of episodesToDelete) {
            await fs.deleteDoc(`episodes/${id}`).catch(() => {});
          }
          for (const id of storageDestinationsToDelete) {
            await fs.deleteDoc(`storageDestinations/${id}`).catch(() => {});
          }
          for (const id of storageObjectsToDelete) {
            await fs.deleteDoc(`storageObjects/${id}`).catch(() => {});
          }
          for (const id of epgProgrammesToDelete) {
            await fs.deleteDoc(`epgSchedule/${id}`);
          }
          for (const item of channelProgrammesToDelete) {
            await deleteChannelSchedule(fs, item.channelId, item.programmeId);
          }

          if (storageDestinationsToDelete.length > 0) {
            await rebuildStoragePoolIndex(fs).catch(() => {});
          }

          const reportId = `cleanup_rep_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
          const now = new Date().toISOString();

          await fs
            .set(`sampleCleanupReports/${reportId}`, {
              reportId,
              executedBy: user.uid,
              reason: body.reason,
              executedAt: now,
              channelsDeleted: channelsToDelete.length,
              contentAssetsDeleted: assetsToDelete.length,
              seriesDeleted: seriesToDelete.length,
              episodesDeleted: episodesToDelete.length,
              storageDestinationsDeleted: storageDestinationsToDelete.length,
              storageObjectsDeleted: storageObjectsToDelete.length,
              totalRecordsDeleted: totalRecordsFound,
              estimatedBytesFreed,
              deletedItems: sampleItems,
            })
            .catch(() => {});

          const auditId = `audit_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
          await fs
            .set(`auditLog/${auditId}`, {
              action: "CLEANUP_SAMPLE_CONTENT",
              actorUid: user.uid,
              targetType: "system",
              targetId: reportId,
              reason: body.reason,
              metadata: {
                reportId,
                totalRecordsDeleted: totalRecordsFound,
                channelsDeleted: channelsToDelete.length,
                contentAssetsDeleted: assetsToDelete.length,
                seriesDeleted: seriesToDelete.length,
                episodesDeleted: episodesToDelete.length,
                storageObjectsDeleted: storageObjectsToDelete.length,
                epgProgrammesDeleted: epgProgrammesToDelete.length,
                channelProgrammesDeleted: channelProgrammesToDelete.length,
                estimatedBytesFreed,
              },
              createdAt: now,
            })
            .catch(() => {});

          return Response.json({
            dryRun: false,
            success: true,
            reportId,
            totalRecordsDeleted: totalRecordsFound,
            channelsDeleted: channelsToDelete.length,
            contentAssetsDeleted: assetsToDelete.length,
            seriesDeleted: seriesToDelete.length,
            episodesDeleted: episodesToDelete.length,
            storageDestinationsDeleted: storageDestinationsToDelete.length,
            storageObjectsDeleted: storageObjectsToDelete.length,
            epgProgrammesDeleted: epgProgrammesToDelete.length,
            channelProgrammesDeleted: channelProgrammesToDelete.length,
            estimatedBytesFreed,
            executedAt: now,
          });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});

/**
 * Wipes every movie, video, series and episode from the catalogue, the database and storage,
 * except titles the owner chose to keep. Dry run lists exactly what would go.
 */
async function purgeAllTitles(
  fs: Firestore,
  request: Request,
  uid: string,
  body: z.infer<typeof bodySchema>,
): Promise<Response> {
  const keep = new Set(body.keepAssetIds);
  const [assets, series, episodes] = await Promise.all([
    fs.query("contentAssets", { limit: 2000 }),
    fs.query("series", { limit: 1000 }).catch(() => []),
    fs.query("episodes", { limit: 2000 }).catch(() => []),
  ]);
  const doomedAssets = assets.filter((asset) => !keep.has(asset.__id));
  const keptSeriesIds = new Set(
    assets
      .filter((asset) => keep.has(asset.__id) && typeof asset["seriesId"] === "string")
      .map((asset) => String(asset["seriesId"])),
  );
  const doomedSeries = series.filter((row) => !keptSeriesIds.has(row.__id) && !keep.has(row.__id));
  const doomedEpisodes = episodes.filter((row) => {
    const assetId = String(row["assetId"] ?? row["contentAssetId"] ?? "");
    return (
      !keep.has(row.__id) &&
      !(assetId && keep.has(assetId)) &&
      !(typeof row["seriesId"] === "string" && keptSeriesIds.has(row["seriesId"]))
    );
  });

  // Optional: every channel goes too, except the platform media library that carries future titles.
  const allChannels = body.includeChannels
    ? await fs.query("channels", { limit: 1000 }).catch(() => [])
    : [];
  const doomedChannels = allChannels.filter(
    (channel) => !(channel["isSystemLibrary"] === true && channel["ownerUid"] === "platform"),
  );

  const sampleItems: SampleItem[] = [
    ...doomedChannels.map((channel) => ({
      collection: "channels",
      id: channel.__id,
      title: String(channel["title"] || channel["name"] || channel.__id),
      reason: [
        String(channel["channelType"] || channel["type"] || "channel"),
        channel["published"] === true ? "published" : "not published",
      ].join(" · "),
    })),
    ...doomedAssets.map((asset) => ({
      collection: "contentAssets",
      id: asset.__id,
      title: String(asset["title"] || asset["name"] || asset.__id),
      reason: [
        String(asset["status"] || "unknown"),
        asset["published"] === true ? "published" : "not published",
        typeof asset["category"] === "string" ? asset["category"] : null,
      ]
        .filter(Boolean)
        .join(" · "),
      sizeBytes:
        Number(asset["actualSizeBytes"] || asset["declaredSizeBytes"] || 0) +
        Number(asset["actualHlsBytes"] || 0),
    })),
    ...doomedSeries.map((row) => ({
      collection: "series",
      id: row.__id,
      title: String(row["title"] || row["name"] || row.__id),
      reason: "Series",
    })),
    ...doomedEpisodes.map((row) => ({
      collection: "episodes",
      id: row.__id,
      title: String(row["title"] || row["name"] || row.__id),
      reason: "Episode",
    })),
  ];
  const estimatedBytesFreed = sampleItems.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);

  if (body.dryRun) {
    return Response.json({
      dryRun: true,
      scope: "all_titles",
      totalRecordsFound: sampleItems.length,
      channelsFound: doomedChannels.length,
      contentAssetsFound: doomedAssets.length,
      seriesFound: doomedSeries.length,
      episodesFound: doomedEpisodes.length,
      storageDestinationsFound: 0,
      storageObjectsFound: 0,
      epgProgrammesFound: 0,
      channelProgrammesFound: 0,
      keptCount: assets.length - doomedAssets.length,
      estimatedBytesFreed,
      sampleItems,
    });
  }

  requireStepUp(request, uid, "permanent_delete");
  if (body.confirmation !== "DELETE_ALL_TITLES") {
    throw new ApiError(
      400,
      "INVALID_CONFIRMATION",
      "Typed confirmation must match DELETE_ALL_TITLES exactly.",
    );
  }
  if (!body.reason || body.reason.trim().length < 5) {
    throw new ApiError(400, "REASON_REQUIRED", "A reason of at least 5 characters is required.");
  }

  let storageObjectsDeleted = 0;
  let bytesFreed = 0;
  const storageErrors: string[] = [];
  for (const asset of doomedAssets) {
    const purge = await purgeTitleStorage(fs, asset.__id, asset).catch((error) => ({
      objectsDeleted: 0,
      bytesFreed: 0,
      errors: [String(error).slice(0, 120)],
    }));
    storageObjectsDeleted += purge.objectsDeleted;
    bytesFreed += purge.bytesFreed;
    for (const error of purge.errors) storageErrors.push(asset.__id + " " + error);
    const sessionIds = [asset["mediaUploadSessionId"], asset["evidenceUploadSessionId"]].filter(
      (value): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value),
    );
    await Promise.all([
      fs.deleteDoc("contentAssets/" + asset.__id).catch(() => {}),
      fs.deleteDoc("videoTranscodeJobs/" + asset.__id).catch(() => {}),
      fs.deleteDoc("movie_curation_overrides/" + asset.__id).catch(() => {}),
      ...sessionIds.map((id) => fs.deleteDoc("producerUploadSessions/" + id).catch(() => {})),
    ]);
  }
  for (const row of doomedSeries) await fs.deleteDoc("series/" + row.__id).catch(() => {});
  for (const row of doomedEpisodes) await fs.deleteDoc("episodes/" + row.__id).catch(() => {});

  // Channels that pointed at a deleted title stop advertising it.
  const doomedIds = new Set(doomedAssets.map((asset) => asset.__id));
  const channels = await fs.query("channels", { limit: 500 }).catch(() => []);
  for (const channel of channels) {
    if (typeof channel["currentAssetId"] === "string" && doomedIds.has(channel["currentAssetId"])) {
      await fs.patchDoc("channels/" + channel.__id, { currentAssetId: null }).catch(() => {});
    }
  }

  let channelProgrammesDeleted = 0;
  let epgProgrammesDeleted = 0;
  if (doomedChannels.length > 0) {
    const doomedChannelIds = new Set(doomedChannels.map((channel) => channel.__id));
    for (const channel of doomedChannels) {
      const programmes = await fs
        .query("channels/" + channel.__id + "/schedule", { limit: 500 })
        .catch(() => []);
      for (const programme of programmes) {
        await deleteChannelSchedule(fs, channel.__id, programme.__id).catch(() => {});
        channelProgrammesDeleted++;
      }
      await fs.deleteDoc("channels/" + channel.__id).catch(() => {});
    }
    const epg = await fs.query("epgSchedule", { limit: 2000 }).catch(() => []);
    for (const programme of epg) {
      if (
        typeof programme["channelId"] === "string" &&
        doomedChannelIds.has(programme["channelId"])
      ) {
        await fs.deleteDoc("epgSchedule/" + programme.__id).catch(() => {});
        epgProgrammesDeleted++;
      }
    }
  }

  const now = new Date().toISOString();
  const reportId = `cleanup_rep_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  await fs
    .set(`sampleCleanupReports/${reportId}`, {
      reportId,
      scope: "all_titles",
      channelsDeleted: doomedChannels.length,
      channelProgrammesDeleted,
      epgProgrammesDeleted,
      executedBy: uid,
      reason: body.reason,
      executedAt: now,
      contentAssetsDeleted: doomedAssets.length,
      seriesDeleted: doomedSeries.length,
      episodesDeleted: doomedEpisodes.length,
      storageObjectsDeleted,
      bytesFreed,
      keptAssetIds: [...keep],
      storageErrors: storageErrors.slice(0, 200),
      deletedItems: sampleItems,
    })
    .catch(() => {});
  await fs
    .set(`auditLog/audit_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`, {
      action: "PURGE_ALL_TITLES",
      actorUid: uid,
      targetType: "system",
      targetId: reportId,
      reason: body.reason,
      metadata: {
        contentAssetsDeleted: doomedAssets.length,
        seriesDeleted: doomedSeries.length,
        episodesDeleted: doomedEpisodes.length,
        channelsDeleted: doomedChannels.length,
        storageObjectsDeleted,
        bytesFreed,
        storageErrorCount: storageErrors.length,
      },
      createdAt: now,
    })
    .catch(() => {});

  return Response.json({
    dryRun: false,
    success: true,
    scope: "all_titles",
    reportId,
    totalRecordsDeleted: sampleItems.length,
    channelsDeleted: doomedChannels.length,
    contentAssetsDeleted: doomedAssets.length,
    seriesDeleted: doomedSeries.length,
    episodesDeleted: doomedEpisodes.length,
    storageDestinationsDeleted: 0,
    storageObjectsDeleted,
    epgProgrammesDeleted,
    channelProgrammesDeleted,
    estimatedBytesFreed: bytesFreed,
    storageErrors: storageErrors.slice(0, 20),
    executedAt: now,
  });
}
