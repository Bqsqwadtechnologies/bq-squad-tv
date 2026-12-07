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
  { src, onStreamError, forceHls = false, ...videoProps },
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
      video.src = src;
      return () => {
        video.removeEventListener("error", onNativeError);
        video.removeAttribute("src");
        video.load();
      };
    }
    let destroyed = false;
    let instance: { destroy: () => void } | null = null;
    void import("hls.js").then(({ default: Hls }) => {
      if (destroyed) return;
      if (!Hls.isSupported()) {
        errorRef.current?.(
          "This browser cannot play this stream. Try Chrome, Edge, Firefox or Safari.",
        );
        return;
      }
      const hls = new Hls({ enableWorker: true, lowLatencyMode: true });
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
      hls.loadSource(src);
      hls.attachMedia(video);
    });
    return () => {
      destroyed = true;
      instance?.destroy();
    };
  }, [src, forceHls]);

  return <video ref={videoRef} {...videoProps} />;
});
