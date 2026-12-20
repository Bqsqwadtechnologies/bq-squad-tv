import { useEffect, useState } from "react";
import { Smartphone, X } from "lucide-react";

const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.bqsqwad.tv";

/**
 * On Android phones, offers to open this same page in the BQ SQWAD TV app. If the app is not
 * installed, Android opens the Play Store instead. Hidden everywhere else.
 */
export function OpenInAppBanner({ appPath, label }: { appPath: string; label: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (typeof navigator === "undefined") return;
    const android = /Android/i.test(navigator.userAgent);
    const insideApp = /; wv\)|BQSqwadTV/i.test(navigator.userAgent);
    setShow(android && !insideApp && sessionStorage.getItem("bq-open-in-app-dismissed") !== "1");
  }, []);
  if (!show) return null;
  const intentUrl =
    "intent://" +
    appPath.replace(/^\/+/, "") +
    "#Intent;scheme=bqsqwad;package=com.bqsqwad.tv;S.browser_fallback_url=" +
    encodeURIComponent(PLAY_STORE_URL) +
    ";end";
  return (
    <div className="flex items-center gap-3 border-b border-cyan-400/20 bg-cyan-400/10 px-4 py-2 text-xs text-white">
      <Smartphone size={16} className="shrink-0 text-cyan-300" />
      <span className="flex-1">{label}</span>
      <a
        href={intentUrl}
        className="rounded-lg bg-cyan-400 px-3 py-1.5 font-bold text-[#020817] hover:bg-cyan-300"
      >
        Open in app
      </a>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => {
          sessionStorage.setItem("bq-open-in-app-dismissed", "1");
          setShow(false);
        }}
        className="text-slate-300 hover:text-white"
      >
        <X size={14} />
      </button>
    </div>
  );
}
