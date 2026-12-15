import { describe, expect, it } from "vitest";
import {
  hasHlsOutput,
  isProgressiveLive,
  markTranscodeFailed,
  progressiveSourceKey,
  progressiveContentType,
  withSourceBinding,
} from "./progressive-playback";
import { hasPlayableOutput, progressivePlaybackFields } from "./published-titles";

const uploaded = {
  status: "uploaded_pending_transcode",
  sourceVerified: true,
  sourceObjectKey: "producers/u1/c1/a1/source/film.mp4",
  sourceDestinationId: "b2-frankfurt",
};

describe("instant progressive playback", () => {
  it("offers verified MP4/WebM uploads for instant playback", () => {
    expect(progressivePlaybackFields(uploaded)).toEqual({
      playbackProtocol: "progressive",
      progressiveSourceKey: "producers/u1/c1/a1/source/film.mp4",
    });
    expect(
      progressiveSourceKey({ ...uploaded, sourceObjectKey: "producers/u1/c1/a1/source/f.webm" }),
    ).toBe("producers/u1/c1/a1/source/f.webm");
  });

  it("rejects other containers, unverified, removed or deleted sources", () => {
    expect(progressiveSourceKey({ ...uploaded, sourceObjectKey: "a/b/film.avi" })).toBeNull();
    expect(progressiveSourceKey({ ...uploaded, sourceVerified: false })).toBeNull();
    expect(progressiveSourceKey({ ...uploaded, status: "deleted" })).toBeNull();
    expect(progressiveSourceKey({ ...uploaded, contentStatus: "blocked" })).toBeNull();
    expect(progressiveSourceKey({ ...uploaded, sourceFileDeletedAt: "2026-01-01" })).toBeNull();
    expect(progressiveSourceKey({ ...uploaded, sourceObjectKey: "a/../b/film.mp4" })).toBeNull();
  });

  it("plays MOV and MKV originals directly instead of waiting for conversion", () => {
    expect(progressiveSourceKey({ ...uploaded, sourceObjectKey: "a/b/film.mov" })).toBe(
      "a/b/film.mov",
    );
    expect(progressiveSourceKey({ ...uploaded, sourceObjectKey: "a/b/film.mkv" })).toBe(
      "a/b/film.mkv",
    );
    expect(progressiveContentType("a/b/film.mov")).toBe("video/mp4");
    expect(progressiveContentType("a/b/film.mkv")).toBe("video/webm");
  });

  it("supports producer-flow field names", () => {
    const producer = {
      status: "pending",
      mediaStoragePath: "producer-uploads/u1/s1/film.mp4",
      mediaSourceDestinationId: "b2-us-east",
      mediaSourceBucket: "bucket-a",
      actualSizeBytes: 1024,
    };
    expect(progressiveSourceKey(producer)).toBe("producer-uploads/u1/s1/film.mp4");
    const view = withSourceBinding(producer);
    expect(view["sourceDestinationId"]).toBe("b2-us-east");
    expect(view["sourceBucket"]).toBe("bucket-a");
  });

  it("counts a progressive-live title as playable but still needing HLS", () => {
    const live = { ...uploaded, status: "ready", playbackProtocol: "progressive" };
    expect(isProgressiveLive(live)).toBe(true);
    expect(hasPlayableOutput(live)).toBe(true);
    expect(hasHlsOutput(live)).toBe(false);
    expect(hasPlayableOutput(uploaded)).toBe(false);
  });

  it("upgrades to HLS once processed output exists", () => {
    const processed = {
      ...uploaded,
      status: "ready",
      playbackProtocol: "hls",
      storagePath: "streams/a1/master.m3u8",
      hlsManifestKey: "streams/a1/master.m3u8",
      transcodeJobStatus: "completed",
    };
    expect(hasHlsOutput(processed)).toBe(true);
    expect(isProgressiveLive(processed)).toBe(false);
    expect(progressivePlaybackFields(processed)).toBeNull();
  });

  it("keeps a progressive-live title online when HLS processing fails", async () => {
    const patches: Record<string, unknown>[] = [];
    const live = { ...uploaded, status: "ready", playbackProtocol: "progressive" };
    const fs = {
      getDoc: async () => live,
      patchDoc: async (_: string, fields: Record<string, unknown>) => patches.push(fields),
    };
    await markTranscodeFailed(fs, "a1", "FFMPEG_FAILED", "2026-12-13T00:00:00Z");
    expect(patches[0]).not.toHaveProperty("status");
    expect(patches[0]?.["transcodeJobStatus"]).toBe("failed");

    const pending = { ...fs, getDoc: async () => uploaded };
    await markTranscodeFailed(pending, "a1", "FFMPEG_FAILED", "2026-12-13T00:00:00Z");
    expect(patches[1]?.["status"]).toBe("transcode_failed");
  });
});
