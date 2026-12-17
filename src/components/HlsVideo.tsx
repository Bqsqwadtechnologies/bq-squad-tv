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
};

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
  { src, onStreamError, forceHls = false, autoPlay, ...videoProps },
  forwardedRef,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  useImperativeHandle(forwardedRef, () => videoRef.current as HTMLVideoElement);
  const errorRef = useRef(onStreamError);
  errorRef.current = onStreamError;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;
    const nativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";
    if (!(forceHls || isHlsSource(src)) || nativeHls) {
      const onNativeError = () => {
        errorRef.current?.(
          "The stream could not be played. It may be offline right now. Try again shortly.",
        );
      };
      video.addEventListener("error", onNativeError);
      video.preload = "auto";
      video.src = src;
      if (autoPlay) startNow(video);
      return () => {
        video.removeEventListener("error", onNativeError);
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
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries += 1;
          hls.recoverMediaError();
          return;
        }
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
      instance?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- autoplay is read when the source changes
  }, [src, forceHls]);

  return <video ref={videoRef} autoPlay={autoPlay} preload="auto" {...videoProps} />;
});
