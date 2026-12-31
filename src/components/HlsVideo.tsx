import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type VideoHTMLAttributes,
} from "react";

type HlsVideoProps = Omit<VideoHTMLAttributes<HTMLVideoElement>, "src"> & {
  src: string;
  /** Called when the stream cannot be loaded or recovered. */
  onStreamError?: (message: string) => void;
  /** Treat the source as HLS even when the link has no .m3u8 ending (provider links). */
  forceHls?: boolean;
  /** What is playing, for the delivery numbers in Zillionaire → Delivery. */
  statsKind?: "vod" | "live" | "party" | "trailer";
  statsContentId?: string | null;
};

type PlaybackStats = {
  openedAt: number;
  startupMs: number | null;
  stallMs: number;
  stallCount: number;
  stallStartedAt: number | null;
  watchMs: number;
  lastTick: number | null;
  bytes: number;
  errors: number;
  fatal: boolean;
  height: number | null;
};

function newStats(): PlaybackStats {
  return {
    openedAt: performance.now(),
    startupMs: null,
    stallMs: 0,
    stallCount: 0,
    stallStartedAt: null,
    watchMs: 0,
    lastTick: null,
    bytes: 0,
    errors: 0,
    fatal: false,
    height: null,
  };
}

/**
 * Watches one viewing: time to first frame, buffering time, time watched and picture height.
 * `send` posts the summary once with sendBeacon, so it still arrives when the tab closes.
 */
function trackPlayback(
  video: HTMLVideoElement,
  stats: PlaybackStats,
  meta: { kind: string; contentId: string | null },
): { stop: () => void; send: () => void } {
  let sent = false;
  const now = () => performance.now();
  const onPlaying = () => {
    const t = now();
    if (stats.startupMs === null) stats.startupMs = Math.round(t - stats.openedAt);
    if (stats.stallStartedAt !== null) {
      stats.stallMs += t - stats.stallStartedAt;
      stats.stallStartedAt = null;
    }
    stats.lastTick = t;
  };
  const onWaiting = () => {
    if (stats.startupMs === null || stats.stallStartedAt !== null) return;
    stats.stallCount += 1;
    stats.stallStartedAt = now();
    stats.lastTick = null;
  };
  const onTime = () => {
    const t = now();
    if (!video.paused && stats.lastTick !== null) {
      const delta = t - stats.lastTick;
      if (delta > 0 && delta < 5000) stats.watchMs += delta;
    }
    stats.lastTick = video.paused ? null : t;
    if (video.videoHeight) stats.height = video.videoHeight;
  };
  const onPause = () => {
    onTime();
    stats.lastTick = null;
  };
  const onError = () => {
    stats.errors += 1;
    stats.fatal = true;
  };
  video.addEventListener("playing", onPlaying);
  video.addEventListener("waiting", onWaiting);
  video.addEventListener("timeupdate", onTime);
  video.addEventListener("pause", onPause);
  video.addEventListener("error", onError);
  const send = () => {
    if (sent) return;
    sent = true;
    onTime();
    if (stats.stallStartedAt !== null) stats.stallMs += now() - stats.stallStartedAt;
    const body = JSON.stringify({
      kind: meta.kind,
      contentId: meta.contentId,
      startupMs: stats.startupMs,
      stallMs: Math.round(stats.stallMs),
      stallCount: stats.stallCount,
      watchMs: Math.round(stats.watchMs),
      bytes: Math.round(stats.bytes),
      errors: stats.errors,
      fatal: stats.fatal,
      height: stats.height,
      platform: "web",
    });
    try {
      const blob = new Blob([body], { type: "application/json" });
      if (!navigator.sendBeacon?.("/api/public/v1/streaming/playback-stats", blob)) {
        void fetch("/api/public/v1/streaming/playback-stats", {
          method: "POST",
          body,
          keepalive: true,
          headers: { "content-type": "application/json" },
        }).catch(() => undefined);
      }
    } catch {
      // Reporting must never affect playback.
    }
  };
  const onHide = () => {
    if (document.visibilityState === "hidden") send();
  };
  window.addEventListener("pagehide", send);
  document.addEventListener("visibilitychange", onHide);
  return {
    send,
    stop: () => {
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("error", onError);
      window.removeEventListener("pagehide", send);
      document.removeEventListener("visibilitychange", onHide);
    },
  };
}

// Fetch the HLS engine as soon as a player page opens, so tapping play doesn't wait for it.
let hlsModule: Promise<typeof import("hls.js")> | null = null;
function loadHlsEngine() {
  hlsModule ??= import("hls.js");
  return hlsModule;
}
if (typeof window !== "undefined")
  void loadHlsEngine().catch(() => {
    hlsModule = null;
  });

/**
 * Start playing as soon as the first frames arrive. Phones block autoplay with sound when
 * the stream starts after a network request, which looked like "the video is slow"; in that
 * case start muted so the picture moves immediately (the viewer can unmute).
 */
function startNow(video: HTMLVideoElement) {
  const attempt = video.play();
  if (!attempt) return;
  attempt.catch((error: unknown) => {
    if ((error as { name?: string })?.name !== "NotAllowedError") return;
    video.muted = true;
    void video.play().catch(() => undefined);
  });
}

function isHlsSource(src: string): boolean {
  try {
    const path = new URL(src, "https://local.invalid").pathname.toLowerCase();
    return path.endsWith(".m3u8");
  } catch {
    return /\.m3u8(?:$|[?#])/i.test(src);
  }
}

/**
 * A <video> that plays HLS everywhere. Safari and most Android browsers play HLS
 * natively; Chrome, Edge and Firefox on desktop need hls.js, which is loaded only
 * when required so it never runs during server rendering.
 */
export const HlsVideo = forwardRef<HTMLVideoElement, HlsVideoProps>(function HlsVideo(
  {
    src,
    onStreamError,
    forceHls = false,
    autoPlay,
    statsKind = "vod",
    statsContentId = null,
    ...videoProps
  },
  forwardedRef,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  useImperativeHandle(forwardedRef, () => videoRef.current as HTMLVideoElement);
  const errorRef = useRef(onStreamError);
  errorRef.current = onStreamError;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;
    const stats = newStats();
    const tracker = trackPlayback(video, stats, { kind: statsKind, contentId: statsContentId });
    const finish = () => {
      tracker.send();
      tracker.stop();
    };
    const nativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";
    if (!(forceHls || isHlsSource(src)) || nativeHls) {
      // A dropped connection or a storage link that expired mid-film should not stop the
      // film: reload the same source at the same moment a few times before giving up.
      let retries = 0;
      const onNativeError = () => {
        if (retries < 3) {
          retries += 1;
          const resumeAt = video.currentTime;
          const wasPlaying = !video.paused || autoPlay;
          window.setTimeout(() => {
            if (!videoRef.current || videoRef.current !== video) return;
            video.src = src;
            video.load();
            const resume = () => {
              video.removeEventListener("loadedmetadata", resume);
              if (resumeAt > 0) video.currentTime = resumeAt;
              if (wasPlaying) void video.play().catch(() => undefined);
            };
            video.addEventListener("loadedmetadata", resume);
          }, 800 * retries);
          return;
        }
        errorRef.current?.(
          "The stream could not be played. It may be offline right now. Try again shortly.",
        );
      };
      const onPlaying = () => {
        retries = 0;
      };
      video.addEventListener("playing", onPlaying);
      video.addEventListener("error", onNativeError);
      video.preload = "auto";
      video.src = src;
      if (autoPlay) startNow(video);
      return () => {
        finish();
        video.removeEventListener("error", onNativeError);
        video.removeEventListener("playing", onPlaying);
        video.removeAttribute("src");
        video.load();
      };
    }
    let destroyed = false;
    let instance: { destroy: () => void } | null = null;
    void loadHlsEngine().then(({ default: Hls }) => {
      if (destroyed) return;
      if (!Hls.isSupported()) {
        errorRef.current?.(
          "This browser cannot play this stream. Try Chrome, Edge, Firefox or Safari.",
        );
        return;
      }
      // Tuned for on-demand titles: start on a quick first rendition and fetch the first
      // segment early, then let quality climb. (Low-latency mode is for live and slows VOD.)
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        startFragPrefetch: true,
        capLevelToPlayerSize: true,
        testBandwidth: false,
        abrEwmaDefaultEstimate: 1_500_000,
        maxBufferLength: 30,
        backBufferLength: 30,
        fragLoadingMaxRetry: 4,
        manifestLoadingMaxRetry: 3,
      });
      instance = hls;
      let mediaRecoveries = 0;
      hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
        const loaded = (data as { frag?: { stats?: { loaded?: number } } }).frag?.stats?.loaded;
        if (typeof loaded === "number" && loaded > 0) stats.bytes += loaded;
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        stats.errors += 1;
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries += 1;
          hls.recoverMediaError();
          return;
        }
        stats.fatal = true;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          errorRef.current?.(
            "The stream could not be reached. Check your connection and try again.",
          );
        } else {
          errorRef.current?.("The stream stopped unexpectedly. Try again.");
        }
        hls.destroy();
      });
      if (autoPlay) hls.once(Hls.Events.MANIFEST_PARSED, () => startNow(video));
      hls.attachMedia(video);
      hls.loadSource(src);
    });
    return () => {
      destroyed = true;
      finish();
      instance?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- autoplay is read when the source changes
  }, [src, forceHls]);

  return <video ref={videoRef} autoPlay={autoPlay} preload="auto" {...videoProps} />;
});
