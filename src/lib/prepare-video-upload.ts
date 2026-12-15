/**
 * Prepares a video in the uploader's browser so it can be watched straight after approval,
 * with no server-side converter.
 *
 * - MP4 and WebM files that browsers already play are uploaded unchanged (no delay).
 * - MOV, MKV and M4V files are repackaged as MP4. When the picture and sound are already in
 *   browser-friendly formats (H.264/VP9/AV1 video, AAC/Opus/MP3 sound — what phones and most
 *   cameras record) this only rewrites the container: no quality loss, and it takes seconds.
 * - Picture or sound formats browsers cannot play (for example HEVC/H.265, ProRes, AC-3) are
 *   re-encoded to H.264 + AAC on the uploader's device. This is slower and depends on what the
 *   device supports.
 * - When the device cannot do either, the original file is uploaded as it is and the uploader
 *   is told it may not play in every browser.
 *
 * The library is loaded only when needed, so it does not slow down any page.
 */

export type PreparedVideo = {
  file: File;
  /** "unchanged" | "repackaged" | "reencoded" | "original_fallback" */
  outcome: "unchanged" | "repackaged" | "reencoded" | "original_fallback";
  /** A short note for the uploader when something was changed or could not be. */
  note: string;
};

const PLAYABLE_VIDEO = new Set(["avc", "vp8", "vp9", "av1"]);
const PLAYABLE_AUDIO = new Set(["aac", "opus", "mp3", "vorbis"]);
const MP4_SAFE_AUDIO = new Set(["aac", "opus", "mp3"]);
/** Above this, the prepared file is written to the browser's private disk instead of memory. */
const IN_MEMORY_LIMIT_BYTES = 1_200 * 1024 * 1024;

function mp4Name(name: string): string {
  const base = name.replace(/\.[^.]+$/, "") || "video";
  return base + ".mp4";
}

function supportsOpfs(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.getDirectory === "function" &&
    typeof FileSystemFileHandle !== "undefined" &&
    "createWritable" in FileSystemFileHandle.prototype
  );
}

export async function prepareVideoForUpload(
  file: File,
  onProgress?: (percent: number, stage: "checking" | "repackaging" | "reencoding") => void,
): Promise<PreparedVideo> {
  const unchanged = (note = ""): PreparedVideo => ({ file, outcome: "unchanged", note });
  const fallback = (why: string): PreparedVideo => ({
    file,
    outcome: "original_fallback",
    note:
      why +
      " The original file was uploaded as it is; it plays in browsers and apps that support its format.",
  });
  if (typeof window === "undefined") return unchanged();

  let mb: typeof import("mediabunny");
  try {
    mb = await import("mediabunny");
  } catch {
    return fallback("This browser could not load the video tools.");
  }

  onProgress?.(0, "checking");
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    let container = "";
    try {
      container = (await input.getMimeType()).split(";")[0]!.trim().toLowerCase();
    } catch {
      return fallback("This video's format could not be read in the browser.");
    }
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    if (!video) return fallback("No picture track was found in this file.");
    const videoCodec = video.codec ?? "";
    const audioCodec = audio?.codec ?? "";
    const videoPlayable = PLAYABLE_VIDEO.has(videoCodec);
    const audioPlayable = !audio || PLAYABLE_AUDIO.has(audioCodec);

    // Already plays everywhere: upload as it is, no waiting.
    if (container === "video/mp4" && videoPlayable && (!audio || MP4_SAFE_AUDIO.has(audioCodec)))
      return unchanged();
    if (container === "video/webm" && videoPlayable && audioPlayable) return unchanged();

    const needsVideoEncode = !videoPlayable;
    const needsAudioEncode = Boolean(audio) && !MP4_SAFE_AUDIO.has(audioCodec);
    if (needsVideoEncode && file.size > 4 * 1024 * 1024 * 1024)
      return fallback(
        `This ${videoCodec.toUpperCase()} video is too large to convert on this device.`,
      );
    if (needsVideoEncode) {
      const canEncode = await mb
        .canEncodeVideo("avc", { width: video.displayWidth, height: video.displayHeight })
        .catch(() => false);
      const canDecode = await video.canDecode().catch(() => false);
      if (!canEncode || !canDecode)
        return fallback(
          `This device cannot convert ${videoCodec.toUpperCase() || "this"} video to a browser format.`,
        );
    }
    if (needsAudioEncode) {
      const canEncode = await mb.canEncodeAudio("aac").catch(() => false);
      const canDecode = audio ? await audio.canDecode().catch(() => false) : false;
      if (!canEncode || !canDecode)
        return fallback(`This device cannot convert ${audioCodec.toUpperCase()} sound.`);
    }

    // Output: memory for normal files, the browser's private disk for very large ones.
    const large = file.size > IN_MEMORY_LIMIT_BYTES;
    let opfsName = "";
    let writable: FileSystemWritableFileStream | null = null;
    let target: InstanceType<typeof mb.BufferTarget> | InstanceType<typeof mb.StreamTarget>;
    if (large) {
      if (!supportsOpfs()) return fallback("This browser cannot prepare such a large file.");
      const root = await navigator.storage.getDirectory();
      opfsName = "bq-upload-" + Date.now() + ".mp4";
      const handle = await root.getFileHandle(opfsName, { create: true });
      writable = await handle.createWritable();
      target = new mb.StreamTarget(
        writable as unknown as WritableStream<import("mediabunny").StreamTargetChunk>,
      );
    } else {
      target = new mb.BufferTarget();
    }
    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: large ? false : "in-memory" }),
      target,
    });
    const conversion = await mb.Conversion.init({
      input,
      output,
      video: needsVideoEncode
        ? { codec: "avc", bitrate: mb.QUALITY_HIGH }
        : { codec: videoCodec as import("mediabunny").VideoCodec },
      audio: audio
        ? needsAudioEncode
          ? { codec: "aac", bitrate: mb.QUALITY_HIGH }
          : { codec: audioCodec as import("mediabunny").AudioCodec }
        : { discard: true },
      showWarnings: false,
    });
    if (!conversion.isValid) {
      await writable?.abort().catch(() => undefined);
      return fallback("This video's format cannot be repackaged in the browser.");
    }
    const stage = needsVideoEncode || needsAudioEncode ? "reencoding" : "repackaging";
    conversion.onProgress = (progress) => onProgress?.(Math.round(progress * 100), stage);
    try {
      await conversion.execute();
    } catch {
      await writable?.abort().catch(() => undefined);
      return fallback("The browser could not finish preparing this video.");
    }

    let prepared: File;
    if (large && opfsName) {
      // StreamTarget closes the writable on finalize.
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(opfsName);
      prepared = await handle.getFile();
      prepared = new File([prepared], mp4Name(file.name), { type: "video/mp4" });
    } else {
      const buffer = (target as InstanceType<typeof mb.BufferTarget>).buffer;
      if (!buffer) return fallback("The browser could not finish preparing this video.");
      prepared = new File([buffer], mp4Name(file.name), { type: "video/mp4" });
    }
    if (prepared.size < 1) return fallback("The prepared video was empty.");
    return {
      file: prepared,
      outcome: stage === "reencoding" ? "reencoded" : "repackaged",
      note:
        stage === "reencoding"
          ? "Converted on this device to MP4 (H.264/AAC) so it plays everywhere."
          : "Repackaged as MP4 so it plays everywhere (no quality change).",
    };
  } finally {
    input.dispose();
  }
}

/** Removes leftover prepared files from the browser's private disk (best effort). */
export async function cleanupPreparedUploads(): Promise<void> {
  try {
    if (!supportsOpfs()) return;
    const root = (await navigator.storage.getDirectory()) as FileSystemDirectoryHandle & {
      keys?: () => AsyncIterable<string>;
    };
    if (!root.keys) return;
    for await (const name of root.keys()) {
      if (name.startsWith("bq-upload-")) await root.removeEntry(name).catch(() => undefined);
    }
  } catch {
    // Never block uploads on cleanup.
  }
}
