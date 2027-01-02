import { useEffect, useRef, useState, type FormEvent } from "react";
import { TrailerPlayer } from "@/components/TrailerPlayer";
import { formatMinorCurrency as money, formatRatePerMinute } from "@/lib/format-money";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  Bookmark,
  Check,
  FastForward,
  Film,
  Globe,
  LoaderCircle,
  MessageSquare,
  PictureInPicture2,
  Play,
  RotateCcw,
  Send,
  Share2,
  ShieldCheck,
  Sliders,
  Sparkles,
  Star,
  Subtitles,
  Tv2,
  Volume2,
  Wallet,
  Maximize,
  Cast,
  AlertTriangle,
  ThumbsUp,
  ThumbsDown,
  BadgeCheck,
  Users,
  Flag,
  Moon,
  Bell,
  Pause,
  RotateCw,
  VolumeX,
  Minimize,
  Ban,
} from "lucide-react";
import { getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";
import { fetchResumeSeconds, saveResumePosition } from "@/lib/viewer-sync-client";
import { CAPTION_LANGUAGES, captionLanguageName } from "@/lib/caption-languages";
import type { PlaybackPreferences } from "@/lib/playback-preferences";
import {
  fetchPlaybackPreferences,
  loadCaptionTrack,
  localPlaybackPreferences,
  savePlaybackPreferences,
} from "@/lib/playback-preferences-client";
import { BrandWatermark } from "@/components/BrandWatermark";
import { HlsVideo } from "@/components/HlsVideo";
import { blockAuthor, confirmBlock } from "@/lib/user-blocks-client";

type Content = {
  id: string;
  channelId: string;
  title: string;
  description: string;
  castMembers?: Array<{ actorName: string; characterName: string; photoUrl: string | null }>;
  category: string;
  posterUrl: string | null;
  hasTrailer?: boolean;
  hasSubtitles?: boolean;
  trailerUrl?: string | null;
  averageStars: number;
  ratingCount: number;
  contentRating: string;
  deliveryMode: string;
  currency: string;
  ratePerMinuteMinor: number;
  rightsCurrent: boolean;
  isPrivatePreview?: boolean;
  bqOriginalMark?: boolean;
  producer?: {
    slug: string;
    name: string;
    verified: boolean;
    blueVerified: boolean;
    brandOverlayText: string;
    brandOverlayLogoUrl: string | null;
  } | null;
};
type Comment = {
  id: string;
  body: string;
  viewerNumber: string;
  createdAt: string | null;
  isMine?: boolean;
};

/**
 * Comments are extra information. A failure loading them must never stop the
 * video, poster or Watch button from showing, so any error gives an empty list.
 */
async function loadCommentsSafely(assetId: string, headers: HeadersInit): Promise<Comment[]> {
  try {
    const response = await fetch(
      "/api/public/v1/content-assets/" + encodeURIComponent(assetId) + "/comments",
      { headers, cache: "no-store" },
    );
    if (!response.ok) return [];
    const parsed = (await response.json()) as unknown;
    return Array.isArray(parsed) ? (parsed as Comment[]) : [];
  } catch {
    return [];
  }
}
type PlaybackState = "playing" | "paused" | "buffering" | "idle" | "ended";

export const Route = createFileRoute("/content/$assetId")({
  component: ContentDetailsPage,
  head: () => ({ meta: [{ title: "Content | BQ SQWAD TV" }] }),
});

export function ContentDetailsPage() {
  const { assetId } = Route.useParams();
  const navigate = useNavigate();
  // The next approved, live episode in this series (from the server), played automatically.
  const [nextEpisode, setNextEpisode] = useState<{
    id: string;
    title: string;
    seasonNumber: number | null;
    episodeNumber: number | null;
  } | null>(null);
  const [authToken, setAuthToken] = useState("");
  const [content, setContent] = useState<Content | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [wallet, setWallet] = useState<{ balanceMinor: number; currency: string } | null>(null);
  const [needsTopUp, setNeedsTopUp] = useState(false);
  // Set from the playback session: true only when this viewing is being charged.
  const [sessionPaid, setSessionPaid] = useState<boolean | null>(null);
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sessionId, setSessionId] = useState("");
  const [playbackUrl, setPlaybackUrl] = useState("");
  const [previewToken, setPreviewToken] = useState("");
  const [isPrivatePreview, setIsPrivatePreview] = useState(false);

  // Batch 5 Player Enhancements
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  // Subtitle and audio choices are saved on the account and shared with the Android app.
  const [playbackPrefs, setPlaybackPrefs] = useState<PlaybackPreferences>(() =>
    localPlaybackPreferences(),
  );
  const [captionUrl, setCaptionUrl] = useState<string>("");
  const [captionNote, setCaptionNote] = useState<string>("");
  const [audioOptions, setAudioOptions] = useState<Array<{ value: string; label: string }>>([]);
  const selectedSubtitle = playbackPrefs.subtitlesEnabled ? playbackPrefs.subtitleLanguage : "off";
  const selectedAudio = playbackPrefs.audioLanguage;
  const updatePlaybackPrefs = (patch: Partial<PlaybackPreferences>) => {
    setPlaybackPrefs((current) => {
      const next = { ...current, ...patch };
      void savePlaybackPreferences(next);
      return next;
    });
  };
  const setSelectedSubtitle = (value: string) =>
    updatePlaybackPrefs(
      value === "off"
        ? { subtitlesEnabled: false }
        : { subtitlesEnabled: true, subtitleLanguage: value },
    );
  const setSelectedAudio = (value: string) => updatePlaybackPrefs({ audioLanguage: value });
  const [selectedQuality, setSelectedQuality] = useState<string>("auto");
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [savedResumeTime, setSavedResumeTime] = useState<number>(0);
  const [hasPromptedResume, setHasPromptedResume] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [reporterName, setReporterName] = useState("");
  const [reporterEmail, setReporterEmail] = useState("");
  const [rightsHolderName, setRightsHolderName] = useState("");
  const [rightsHolderEmail, setRightsHolderEmail] = useState("");
  const [reporterOrganization, setReporterOrganization] = useState("");
  const [workClaimed, setWorkClaimed] = useState("");
  const [proofLinkOrPath, setProofLinkOrPath] = useState("");
  const [goodFaithStatement, setGoodFaithStatement] = useState(false);
  const [signature, setSignature] = useState("");
  const [rightsBasis, setRightsBasis] = useState("");
  const [reportDetails, setReportDetails] = useState("");
  const [reportDeclaration, setReportDeclaration] = useState(false);
  const [inWatchlist, setInWatchlist] = useState(false);
  const [showSkipIntro, setShowSkipIntro] = useState(false);
  const [nextEpisodeAvailable, setNextEpisodeAvailable] = useState(false);
  // Batch 10 Viewer features
  const [likeCount, setLikeCount] = useState<number>(0);
  const [dislikeCount, setDislikeCount] = useState<number>(0);
  const [userReaction, setUserReaction] = useState<"like" | "dislike" | null>(null);
  const [sleepTimer, setSleepTimer] = useState<string>("off");
  const [sleepTimerEndsAt, setSleepTimerEndsAt] = useState<number | null>(null);
  const [reminder, setReminder] = useState<{ remindAt: string; status: string } | null>(null);
  const [reminderMenuOpen, setReminderMenuOpen] = useState(false);
  const [reminderCustom, setReminderCustom] = useState("");
  const [reminderBusy, setReminderBusy] = useState(false);
  const reminderActive = reminder?.status === "scheduled";
  const [partyModalOpen, setPartyModalOpen] = useState(false);
  const [partyMaxParticipants, setPartyMaxParticipants] = useState(10);
  const [partyBusy, setPartyBusy] = useState(false);
  const [commentReportModalOpen, setCommentReportModalOpen] = useState(false);
  const [targetCommentId, setTargetCommentId] = useState("");
  const [commentReportReason, setCommentReportReason] = useState<
    "harassment" | "hate_speech" | "spam" | "inappropriate" | "spoiler" | "other"
  >("spam");
  const [commentReportDetails, setCommentReportDetails] = useState("");
  const [commentReportBusy, setCommentReportBusy] = useState(false);

  const [nextEpisodeCountdown, setNextEpisodeCountdown] = useState<number | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchPlaybackPreferences().then((prefs) => {
      if (!cancelled) setPlaybackPrefs(prefs);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Loads the title's captions (as uploaded, or translated automatically) into a <track>.
  const hasSubtitles = content?.hasSubtitles === true;
  useEffect(() => {
    if (!hasSubtitles || !playbackPrefs.subtitlesEnabled) {
      setCaptionUrl("");
      setCaptionNote("");
      return;
    }
    let cancelled = false;
    let created = "";
    const language = playbackPrefs.subtitleLanguage;
    setCaptionNote(
      language === "original" ? "" : `Translating captions to ${captionLanguageName(language)}…`,
    );
    void loadCaptionTrack(assetId, language).then((result) => {
      if (cancelled) {
        if ("url" in result) URL.revokeObjectURL(result.url);
        return;
      }
      if ("url" in result) {
        created = result.url;
        setCaptionUrl(result.url);
        setCaptionNote("");
      } else {
        setCaptionUrl("");
        setCaptionNote(result.error);
      }
    });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [assetId, hasSubtitles, playbackPrefs.subtitlesEnabled, playbackPrefs.subtitleLanguage]);

  // Shows the newest caption track (browsers leave added tracks hidden otherwise).
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = Array.from(video.textTracks ?? []);
    tracks.forEach((track, index) => {
      track.mode = captionUrl && index === tracks.length - 1 ? "showing" : "disabled";
    });
  }, [captionUrl]);

  // Picks the preferred audio language when the stream carries more than one (Safari exposes them).
  const applyAudioPreference = (video: HTMLVideoElement) => {
    const list = (
      video as HTMLVideoElement & {
        audioTracks?: ArrayLike<{ language: string; label: string; enabled: boolean }>;
      }
    ).audioTracks;
    if (!list || list.length < 2) {
      setAudioOptions([]);
      return;
    }
    const tracks = Array.from(list);
    setAudioOptions(
      tracks
        .filter((track) => track.language)
        .map((track) => ({
          value: track.language,
          label: track.label || captionLanguageName(track.language),
        })),
    );
    const wanted = playbackPrefs.audioLanguage;
    if (wanted === "original") return;
    const match = tracks.find((track) => track.language.toLowerCase().startsWith(wanted));
    if (match) tracks.forEach((track) => (track.enabled = track === match));
  };
  useEffect(() => {
    if (videoRef.current) applyAudioPreference(videoRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-apply only when the choice changes
  }, [playbackPrefs.audioLanguage]);
  const sessionRef = useRef("");
  const sequenceRef = useRef(0);
  // Signed lease from the server; every heartbeat must send the latest one.
  const leaseTokenRef = useRef("");
  const heartbeatFailuresRef = useRef(0);
  const playbackStateRef = useRef<PlaybackState>("idle");
  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [videoPaused, setVideoPaused] = useState(true);
  const [videoMuted, setVideoMuted] = useState(false);
  const [videoTime, setVideoTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Every video fills the player like a TV, whatever shape it was filmed in. "Fit" shows the
  // whole picture with bars. Pinch, Ctrl + scroll or double-click zooms in either mode.
  const [fillScreen, setFillScreen] = useState(true);
  const [videoZoom, setVideoZoom] = useState(1);
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);

  // Turning a phone sideways while a video plays fills the screen, like YouTube, even when
  // the browser refuses real full screen without a tap.
  const [phoneLandscape, setPhoneLandscape] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(orientation: landscape) and (max-height: 540px)");
    const update = () => setPhoneLandscape(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    const onChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const current = document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      const active = current !== null && current === playerShellRef.current;
      setIsFullscreen(active);
      // Leaving full screen with the phone's back button or swipe must also release landscape.
      if (!active) {
        try {
          (window.screen.orientation as unknown as { unlock?: () => void })?.unlock?.();
        } catch {
          // Not supported on this browser.
        }
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    // Older Android WebViews and Samsung Internet only send the prefixed event.
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  async function togglePlayerFullscreen() {
    const shell = playerShellRef.current;
    const video = videoRef.current as
      (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    if (document.fullscreenElement || doc.webkitFullscreenElement) {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
      else await Promise.resolve(doc.webkitExitFullscreen?.()).catch(() => undefined);
      setIsFullscreen(false);
      try {
        (window.screen.orientation as unknown as { unlock?: () => void })?.unlock?.();
      } catch {
        // Not supported on this browser.
      }
      return;
    }
    const legacyShell = shell as
      (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    if (shell?.requestFullscreen || legacyShell?.webkitRequestFullscreen) {
      // Full screen on the whole player box so our buttons stay on top of the video.
      // Hiding the navigation bar keeps mobile Chrome's bars from covering the controls.
      const enter = shell?.requestFullscreen
        ? () => shell.requestFullscreen({ navigationUI: "hide" })
        : async () => legacyShell?.webkitRequestFullscreen?.();
      const entered = await enter()
        .then(() => true)
        .catch(() => {
          video?.webkitEnterFullscreen?.();
          return false;
        });
      if (entered) setIsFullscreen(true);
      try {
        // Rotate to match the video: sideways for wide videos, upright for vertical ones.
        const portraitVideo =
          !!video && video.videoWidth > 0 && video.videoHeight > video.videoWidth;
        await (
          window.screen.orientation as unknown as { lock?: (o: string) => Promise<void> }
        ).lock?.(portraitVideo ? "portrait" : "landscape");
      } catch {
        // Orientation lock is optional (desktop browsers refuse it).
      }
    } else {
      // iPhone Safari only allows the video itself to go full screen.
      video?.webkitEnterFullscreen?.();
    }
  }

  async function leaveFullscreenThen(action: () => void) {
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    action();
  }

  function togglePlayPause() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }

  function seekBy(seconds: number) {
    const video = videoRef.current;
    if (!video) return;
    const end = Number.isFinite(video.duration) ? video.duration : video.currentTime + seconds;
    video.currentTime = Math.min(Math.max(0, video.currentTime + seconds), end);
  }

  async function api(path: string, init: RequestInit = {}) {
    // Website ID tokens last an hour. Always ask for a current one so a viewer who has had
    // the page open for a while is not treated as signed out when they press play.
    const send = async () => {
      const token = (await restoreWebSession()) ?? authToken;
      if (token && token !== authToken) setAuthToken(token);
      return fetch(path, {
        ...init,
        headers: { ...(await getWebAuthHeaders(token)), ...(init.headers ?? {}) },
        cache: "no-store",
      });
    };
    let response = await send();
    if (response.status === 401) response = await send();
    const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      // Free titles can be watched signed out, so a stream or lease error on a free title
      // must not tell the visitor to sign in. Only paid titles prompt for sign-in.
      const titleIsFree = Boolean(content) && content!.ratePerMinuteMinor <= 0;
      if (response.status === 401 && !titleIsFree) setNeedsSignIn(true);
      // Only paid titles can run out of balance; free titles never ask for a top-up.
      if (
        result["code"] === "INSUFFICIENT_FUNDS" ||
        result["code"] === "DAILY_SPEND_LIMIT_REACHED" ||
        result["code"] === "STREAM_WALLET_EXHAUSTED"
      )
        setNeedsTopUp(true);
      throw new Error(
        typeof result["error"] === "string"
          ? result["error"]
          : "The request could not be completed.",
      );
    }
    return result;
  }

  async function loadContent(idAuthToken: string) {
    const headers = await getWebAuthHeaders(idAuthToken);
    const previewQuery = previewToken ? "?previewToken=" + encodeURIComponent(previewToken) : "";
    const contentResponse = await fetch(
      "/api/public/v1/content-assets/" + encodeURIComponent(assetId) + previewQuery,
      { headers, cache: "no-store" },
    );
    const contentResult = (await contentResponse.json()) as {
      content?: Content;
      error?: string;
      nextEpisode?: typeof nextEpisode;
    };
    if (!contentResponse.ok || !contentResult.content)
      throw new Error(contentResult.error ?? "This content is not available.");
    // Show the title straight away; comments, reactions and reminders load alongside.
    setContent(contentResult.content);
    setNextEpisode(contentResult.nextEpisode ?? null);
    setNextEpisodeAvailable(Boolean(contentResult.nextEpisode));
    if (!previewToken) void loadCommentsSafely(assetId, headers).then(setComments);
    else setComments([]);
    // Load reaction counts once for this content item.
    fetch("/api/public/v1/reactions?targetType=video&targetId=" + encodeURIComponent(assetId), {
      headers,
    })
      .then((r) => r.json())
      .then((data) => {
        if (typeof data.likeCount === "number") setLikeCount(data.likeCount);
        if (typeof data.dislikeCount === "number") setDislikeCount(data.dislikeCount);
        if (data.userReaction) setUserReaction(data.userReaction);
      })
      .catch(() => {});
    loadReminder(headers);
  }

  function loadReminder(headers: HeadersInit) {
    fetch("/api/public/v1/reminders/titles/" + encodeURIComponent(assetId), {
      headers,
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { reminder?: { remindAt?: string; status?: string } | null } | null) => {
        const r = data?.reminder;
        setReminder(
          r && typeof r.remindAt === "string"
            ? { remindAt: r.remindAt, status: String(r.status ?? "scheduled") }
            : null,
        );
      })
      .catch(() => {});
  }

  async function scheduleReminder(at: Date) {
    if (reminderBusy) return;
    setReminderBusy(true);
    setError("");
    try {
      const res = await api("/api/public/v1/reminders/titles", {
        method: "POST",
        body: JSON.stringify({
          titleId: assetId,
          remindAt: at.toISOString(),
          ...(content?.title ? { titleName: content.title } : {}),
        }),
      });
      const saved = res["reminder"] as { remindAt?: string } | undefined;
      setReminder({ remindAt: saved?.remindAt ?? at.toISOString(), status: "scheduled" });
      setInWatchlist(true);
      setReminderMenuOpen(false);
      setMessage(
        "Reminder set for " +
          new Date(saved?.remindAt ?? at).toLocaleString([], {
            weekday: "short",
            day: "numeric",
            month: "short",
            hour: "numeric",
            minute: "2-digit",
          }) +
          ". We'll notify you here and on your phone.",
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not set the reminder.");
    } finally {
      setReminderBusy(false);
    }
  }

  async function cancelReminder() {
    if (reminderBusy) return;
    setReminderBusy(true);
    try {
      await api("/api/public/v1/reminders/titles/" + encodeURIComponent(assetId), {
        method: "DELETE",
      });
      setReminder(null);
      setReminderMenuOpen(false);
      setMessage("Reminder cancelled.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not cancel the reminder.");
    } finally {
      setReminderBusy(false);
    }
  }

  function reminderPresets(): Array<{ label: string; at: Date }> {
    const now = new Date();
    const at = (days: number, hour: number) => {
      const d = new Date(now);
      d.setDate(d.getDate() + days);
      d.setHours(hour, 0, 0, 0);
      return d;
    };
    const tonight = at(0, 20);
    const saturday = at((6 - now.getDay() + 7) % 7 || 7, 10);
    const presets = [{ label: "In 1 hour", at: new Date(now.getTime() + 60 * 60_000) }];
    if (tonight.getTime() - now.getTime() > 30 * 60_000)
      presets.push({ label: "Tonight, 8 PM", at: tonight });
    presets.push({ label: "Tomorrow, 8 PM", at: at(1, 20) });
    presets.push({ label: "Saturday, 10 AM", at: saturday });
    return presets;
  }

  useEffect(() => {
    try {
      const savedWatchlist = localStorage.getItem("bq_viewer_library");
      if (savedWatchlist) {
        const list = JSON.parse(savedWatchlist);
        if (Array.isArray(list)) {
          setInWatchlist(list.some((item: { id: string }) => item.id === assetId));
        }
      }
    } catch {
      // Ignore storage error
    }
  }, [assetId]);

  useEffect(() => {
    let local = 0;
    try {
      const stored = localStorage.getItem(`bq_resume_${assetId}`);
      if (stored) {
        const seconds = parseFloat(stored);
        if (!isNaN(seconds) && seconds > 5) {
          local = seconds;
          setSavedResumeTime(seconds);
        }
      }
    } catch {
      // Ignore storage error
    }
    // A title started on the app or another browser resumes from the account's saved place.
    let active = true;
    void fetchResumeSeconds(assetId).then((remote) => {
      if (active && remote > 5 && remote > local) setSavedResumeTime(remote);
    });
    return () => {
      active = false;
    };
  }, [assetId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const grantToken =
          params.get("preview") === "true" ? (params.get("previewToken") ?? "") : "";
        if (active) {
          setPreviewToken(grantToken);
          setIsPrivatePreview(Boolean(grantToken));
        }

        // Loads the title, then comments, reactions, reminder and watchlist all at once.
        // Only the title itself is waited for, so the page and player appear quickly.
        const loadFor = async (idAuthToken: string) => {
          const headers = await getWebAuthHeaders(idAuthToken);
          const previewQuery = grantToken ? "?previewToken=" + encodeURIComponent(grantToken) : "";
          const commentsPromise = grantToken
            ? Promise.resolve<Comment[]>([])
            : loadCommentsSafely(assetId, headers);
          const contentResponse = await fetch(
            "/api/public/v1/content-assets/" + encodeURIComponent(assetId) + previewQuery,
            { headers, cache: "no-store" },
          );
          const contentResult = (await contentResponse.json()) as {
            content?: Content;
            error?: string;
            nextEpisode?: typeof nextEpisode;
          };
          if (!contentResponse.ok || !contentResult.content)
            throw new Error(contentResult.error ?? "This content is not available.");
          if (!active) return;
          setError("");
          setContent(contentResult.content);
          setNextEpisode(contentResult.nextEpisode ?? null);
          setNextEpisodeAvailable(Boolean(contentResult.nextEpisode));
          void commentsPromise.then((items) => {
            if (active) setComments(items);
          });
          if (grantToken) return;
          void Promise.allSettled([
            fetch(
              "/api/public/v1/reactions?targetType=video&targetId=" + encodeURIComponent(assetId),
              { headers },
            )
              .then((r) => r.json())
              .then((data) => {
                if (!active) return;
                if (typeof data.likeCount === "number") setLikeCount(data.likeCount);
                if (typeof data.dislikeCount === "number") setDislikeCount(data.dislikeCount);
                if (data.userReaction) setUserReaction(data.userReaction);
              }),
            Promise.resolve(loadReminder(headers)),
            idAuthToken
              ? fetch("/api/public/v1/watchlist", { headers, cache: "no-store" })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((data: { items?: Array<{ titleId?: string }> } | null) => {
                    if (active && Array.isArray(data?.items)) {
                      setInWatchlist(data.items.some((item) => item.titleId === assetId));
                    }
                  })
              : Promise.resolve(),
          ]);
        };

        const idAuthToken = await restoreWebSession();
        if (!active) return;
        if (idAuthToken) {
          setAuthToken(idAuthToken);
          await loadFor(idAuthToken);
          return;
        }
        // No session yet. Signed-out visitors still see the title and can watch free titles,
        // so show it now instead of waiting. A slow network or cold server can make the first
        // restore fail for a signed-in viewer, so keep trying quietly and reload once signed in.
        setAuthToken("");
        let signedOutError: unknown = null;
        try {
          await loadFor("");
        } catch (caught) {
          // Some titles need a signed-in viewer; wait for the session retries below.
          signedOutError = caught;
        }
        for (let attempt = 1; attempt < 3; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 700));
          if (!active) return;
          const retried = await restoreWebSession();
          if (retried && active) {
            setAuthToken(retried);
            await loadFor(retried);
            return;
          }
        }
        if (signedOutError) throw signedOutError;
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : "Could not load content.");
      }
    })();
    return () => {
      active = false;
    };
  }, [assetId]);

  useEffect(() => {
    // Signed-out viewers watching a free title send heartbeats too.
    if (!sessionId) return;
    let stopped = false;
    let timer = 0;
    let inFlight = false;
    const beat = () => {
      const video = videoRef.current;
      if (stopped || !video || !sessionRef.current || inFlight) return;
      inFlight = true;
      // Read the real player state at send time. A buffering event used to leave the state
      // stuck on "buffering", so the server never billed and the wallet never went down.
      const liveState: PlaybackState = video.ended
        ? "ended"
        : video.paused
          ? "paused"
          : video.readyState < 3 && !video.seeking
            ? "buffering"
            : "playing";
      playbackStateRef.current = liveState;
      // The sequence only moves on after the server accepted it, so a retry after a dropped
      // connection resends the same heartbeat instead of getting out of step.
      const clientSequence = sequenceRef.current + 1;
      void api("/api/public/v1/sessions/" + encodeURIComponent(sessionRef.current) + "/heartbeat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientSequence,
          playbackState: liveState,
          playbackPositionMs: Math.max(0, Math.floor(video.currentTime * 1000)),
          leaseToken: leaseTokenRef.current,
        }),
      })
        .then((result) => {
          sequenceRef.current = clientSequence;
          heartbeatFailuresRef.current = 0;
          if (typeof result["leaseToken"] === "string")
            leaseTokenRef.current = result["leaseToken"];
          // Show the debited balance straight away.
          if (typeof result["walletBalanceMinor"] === "number")
            setWallet((current) => ({
              balanceMinor: result["walletBalanceMinor"] as number,
              currency: String(result["currency"] ?? current?.currency ?? ""),
            }));
          if (result["active"] === false) {
            setMessage(
              typeof result["message"] === "string"
                ? (result["message"] as string)
                : "This playback session has ended. Check your wallet or viewing limit before starting again.",
            );
            setPlaybackUrl("");
            setSessionId("");
            sessionRef.current = "";
          }
        })
        .catch((caught) => {
          // One missed heartbeat (a network blip) is fine; the server issues 120-second leases.
          heartbeatFailuresRef.current += 1;
          if (heartbeatFailuresRef.current < 2) return;
          heartbeatFailuresRef.current = 0;
          setError(caught instanceof Error ? caught.message : "Playback heartbeat failed.");
          setPlaybackUrl("");
          setSessionId("");
          sessionRef.current = "";
        })
        .finally(() => {
          inFlight = false;
        });
    };
    // First beat a few seconds in marks playback as started; after that the wallet is
    // debited every 30 seconds for the seconds actually watched.
    const first = window.setTimeout(beat, 5000);
    timer = window.setInterval(beat, 30000);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [sessionId]);

  // Synced progress: save where the viewer is to the account every 15 seconds and when they
  // pause or leave, so the Android app and other browsers can continue from the same place.
  const syncTitleRef = useRef<{ title: string; posterUrl: string | null }>({
    title: "",
    posterUrl: null,
  });
  syncTitleRef.current = { title: content?.title ?? "", posterUrl: content?.posterUrl ?? null };
  useEffect(() => {
    if (!sessionId) return;
    let lastSaved = -1;
    const save = () => {
      const video = videoRef.current;
      const meta = syncTitleRef.current;
      if (!video || !meta.title || !Number.isFinite(video.duration) || video.duration < 1) return;
      const at = Math.floor(video.currentTime);
      if (at < 5 || Math.abs(at - lastSaved) < 5) return;
      lastSaved = at;
      void saveResumePosition({
        titleId: assetId,
        title: meta.title,
        positionSeconds: at,
        durationSeconds: video.duration,
        ...(meta.posterUrl ? { posterUrl: meta.posterUrl } : {}),
      });
    };
    const timer = window.setInterval(() => {
      if (videoRef.current && !videoRef.current.paused) save();
    }, 15_000);
    const video = videoRef.current;
    video?.addEventListener("pause", save);
    const onHide = () => {
      if (document.visibilityState === "hidden") save();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", save);
    return () => {
      save();
      window.clearInterval(timer);
      video?.removeEventListener("pause", save);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", save);
    };
  }, [sessionId, assetId]);

  // Viewing meter ticker
  useEffect(() => {
    if (!sessionId) return;
    const ticker = window.setInterval(() => {
      if (videoRef.current && !videoRef.current.paused) {
        setElapsedSeconds((prev) => prev + 1);
        const curr = videoRef.current.currentTime;
        setShowSkipIntro(curr > 0 && curr < 90);
        try {
          localStorage.setItem(`bq_resume_${assetId}`, String(Math.floor(curr)));
        } catch {
          // Ignore storage error
        }
      }
    }, 1000);
    return () => window.clearInterval(ticker);
  }, [sessionId, assetId]);

  // Tapping a poster opens the title with #play: start watching straight away.
  const autoStartedRef = useRef(false);
  // A new title (e.g. the next episode) may auto-start again.
  useEffect(() => {
    autoStartedRef.current = false;
    setNextEpisodeCountdown(null);
  }, [assetId]);
  useEffect(() => {
    if (autoStartedRef.current || !content || content.id !== assetId) return;
    // Signed-out visitors auto-start only free titles; paid ones need an account.
    if (!authToken && content.ratePerMinuteMinor > 0 && !isPrivatePreview) return;
    if (typeof window === "undefined" || window.location.hash !== "#play") return;
    if (content.deliveryMode !== "bq_hosted") return;
    autoStartedRef.current = true;
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    void startPlayback(savedResumeTime > 0 ? savedResumeTime : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once when the title is ready
  }, [content, authToken]);

  function playNextEpisode() {
    if (!nextEpisode) return;
    setNextEpisodeCountdown(null);
    void navigate({
      to: "/content/$assetId",
      params: { assetId: nextEpisode.id },
      hash: "play",
    });
  }

  // When an episode finishes, count down 5 seconds, then play the next one.
  useEffect(() => {
    if (nextEpisodeCountdown === null) return;
    if (nextEpisodeCountdown <= 0) {
      playNextEpisode();
      return;
    }
    const timer = window.setTimeout(
      () => setNextEpisodeCountdown((n) => (n === null ? null : n - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ticks on the countdown only
  }, [nextEpisodeCountdown]);

  async function startPlayback(resumeFrom?: number) {
    setBusy(true);
    setError("");
    setMessage("");
    setNeedsTopUp(false);
    try {
      const result = await api("/api/public/v1/sessions/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channelId: content?.channelId,
          contentAssetId: assetId,
          clientPlatform: "web",
          idempotencyKey: crypto.randomUUID(),
          ...(previewToken ? { previewToken } : {}),
        }),
      });
      const id = String(result["sessionId"] ?? "");
      const url = String(result["playbackUrl"] ?? "");
      if (!id || !url) throw new Error("The server did not return a valid playback session.");
      sessionRef.current = id;
      sequenceRef.current = 0;
      heartbeatFailuresRef.current = 0;
      leaseTokenRef.current = String(result["leaseToken"] ?? "");
      playbackStateRef.current = "idle";
      setSessionId(id);
      setPlaybackUrl(url);
      setElapsedSeconds(0);
      const paid = result["paidPlayback"] !== false && Number(result["ratePerMinuteMinor"]) > 0;
      setSessionPaid(paid);
      if (typeof result["walletBalanceMinor"] === "number")
        setWallet({
          balanceMinor: result["walletBalanceMinor"],
          currency: String(result["currency"] ?? content?.currency ?? ""),
        });
      setMessage(
        isPrivatePreview
          ? "Private preview started. No viewing charges will be applied."
          : paid
            ? "Playback session started. Charges are based on verified playback time."
            : "Free to watch. No charges will be applied.",
      );

      if (resumeFrom && resumeFrom > 0) {
        setTimeout(() => {
          if (videoRef.current) {
            videoRef.current.currentTime = resumeFrom;
          }
        }, 500);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Playback could not be started.");
    } finally {
      setBusy(false);
    }
  }

  async function endPlayback() {
    const id = sessionRef.current;
    if (!id) return;
    setBusy(true);
    try {
      await api("/api/public/v1/sessions/" + encodeURIComponent(id) + "/end", { method: "POST" });
      setMessage("Playback ended and the completed viewing intervals were settled.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not end playback cleanly.");
    } finally {
      sessionRef.current = "";
      setSessionId("");
      setPlaybackUrl("");
      setSessionPaid(null);
      setBusy(false);
    }
  }

  function handleSpeedChange(rate: number) {
    setPlaybackSpeed(rate);
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
  }

  function handleSkipIntro() {
    if (videoRef.current) {
      videoRef.current.currentTime += 85;
      setShowSkipIntro(false);
    }
  }

  async function handleTogglePiP() {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (videoRef.current) {
        await videoRef.current.requestPictureInPicture();
      }
    } catch {
      // Picture-in-picture not supported or prevented
    }
  }

  function toggleWatchlist() {
    const willSave = !inWatchlist;
    // Save to the account too, so the watchlist matches on the app and other browsers.
    void api(
      willSave
        ? "/api/public/v1/watchlist"
        : "/api/public/v1/watchlist/" + encodeURIComponent(assetId),
      willSave
        ? {
            method: "POST",
            body: JSON.stringify({
              titleId: assetId,
              ...(content?.title ? { titleName: content.title } : {}),
              ...(content?.posterUrl?.startsWith("http") ? { posterUrl: content.posterUrl } : {}),
            }),
          }
        : { method: "DELETE" },
    ).catch(() => undefined);
    setInWatchlist((prev) => {
      const next = !prev;
      try {
        const raw = localStorage.getItem("bq_viewer_library");
        let list: Array<{
          id: string;
          title: string;
          type: string;
          genre: string;
          posterUrl: string;
          addedAt: string;
        }> = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(list)) list = [];
        if (next && content) {
          if (!list.some((i) => i.id === assetId)) {
            list.unshift({
              id: assetId,
              title: content.title,
              type: content.category.toLowerCase().includes("series") ? "series" : "movie",
              genre: content.category,
              posterUrl: content.posterUrl || "/brand/og-image.png",
              addedAt: new Date().toISOString().slice(0, 10),
            });
          }
        } else {
          list = list.filter((i) => i.id !== assetId);
        }
        localStorage.setItem("bq_viewer_library", JSON.stringify(list));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }

  async function handleReaction(vote: "like" | "dislike") {
    const nextVote = userReaction === vote ? "none" : vote;
    try {
      const res = await api("/api/public/v1/reactions", {
        method: "POST",
        body: JSON.stringify({
          targetType: "video",
          targetId: assetId,
          reaction: nextVote,
          title: content?.title,
          posterUrl: content?.posterUrl,
        }),
      });
      if (typeof res["likeCount"] === "number") setLikeCount(res["likeCount"] as number);
      if (typeof res["dislikeCount"] === "number") setDislikeCount(res["dislikeCount"] as number);
      setUserReaction(res["userReaction"] as "like" | "dislike" | null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save reaction.");
    }
  }

  async function handleCreateWatchParty() {
    if (!content) return;
    setPartyBusy(true);
    setError("");
    try {
      const res = await api("/api/public/v1/watch-parties/", {
        method: "POST",
        body: JSON.stringify({
          targetType: "movie",
          targetId: assetId,
          title: content.title,
          posterUrl: content.posterUrl,
          streamUrl: playbackUrl || null,
          contentRating: content.contentRating || "PG-13",
          maxParticipants: partyMaxParticipants,
        }),
      });
      const party = res["party"] as { id?: string; roomCode?: string } | undefined;
      if (party?.id) {
        window.location.assign(`/watch-party/${party.id}?code=${party.roomCode ?? ""}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create watch party.");
    } finally {
      setPartyBusy(false);
      setPartyModalOpen(false);
    }
  }

  async function submitCommentReport(e: FormEvent) {
    e.preventDefault();
    if (!targetCommentId) return;
    setCommentReportBusy(true);
    try {
      await api("/api/public/v1/comment-reports", {
        method: "POST",
        body: JSON.stringify({
          commentId: targetCommentId,
          assetId,
          reason: commentReportReason,
          details: commentReportDetails,
        }),
      });
      setMessage("Comment report submitted for moderator review.");
      setCommentReportModalOpen(false);
      setCommentReportDetails("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to report comment.");
    } finally {
      setCommentReportBusy(false);
    }
  }

  function handleSleepTimerChange(mins: string) {
    setSleepTimer(mins);
    if (mins === "off") {
      setSleepTimerEndsAt(null);
    } else {
      const durationMs = parseInt(mins, 10) * 60 * 1000;
      setSleepTimerEndsAt(Date.now() + durationMs);
    }
  }

  useEffect(() => {
    if (!sleepTimerEndsAt) return;
    const interval = setInterval(() => {
      if (Date.now() >= sleepTimerEndsAt) {
        if (videoRef.current) {
          videoRef.current.pause();
          setMessage("Sleep timer reached. Playback paused.");
        }
        setSleepTimer("off");
        setSleepTimerEndsAt(null);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [sleepTimerEndsAt]);

  async function handleShare() {
    const shareData = {
      title: content?.title ?? "BQ SQWAD TV",
      text: content?.description ?? "Watch on BQ SQWAD TV",
      url: window.location.href,
    };
    if (navigator.share) {
      try {
        await navigator.share(shareData);
      } catch {
        // Share dismissed
      }
    } else {
      try {
        await navigator.clipboard.writeText(window.location.href);
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2500);
      } catch {
        // Clipboard error
      }
    }
  }

  async function submitCopyrightReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reportDeclaration || !goodFaithStatement) {
      setError("Please confirm both statements of good faith and accuracy.");
      return;
    }
    if (!signature.trim()) {
      setError("Please provide an electronic signature.");
      return;
    }
    setReportBusy(true);
    setError("");
    try {
      const response = await fetch("/api/public/v1/content-reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "content_asset",
          targetId: assetId,
          reason: "copyright_infringement",
          details: reportDetails,
          reporterName,
          reporterEmail,
          reporterOrganization,
          workClaimed: workClaimed || rightsBasis,
          proofLinkOrPath,
          goodFaithStatement: true,
          signature,
          rightsHolderName,
          rightsHolderEmail,
          rightsBasis: rightsBasis || workClaimed,
          declaration: true,
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "The copyright report could not be submitted.");
      setReportOpen(false);
      setReportDetails("");
      setRightsBasis("");
      setWorkClaimed("");
      setProofLinkOrPath("");
      setSignature("");
      setGoodFaithStatement(false);
      setReportDeclaration(false);
      setMessage(
        "Copyright report received. Video is now under review and counter-notice window is open.",
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "The copyright report could not be submitted.",
      );
    } finally {
      setReportBusy(false);
    }
  }
  async function rateContent(value: number) {
    setError("");
    try {
      await api("/api/public/v1/content-assets/" + encodeURIComponent(assetId) + "/rating", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stars: value }),
      });
      setStars(value);
      setMessage("Your rating was saved.");
      await loadContent(authToken);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Rating could not be saved.");
    }
  }

  async function submitComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/public/v1/content-assets/" + encodeURIComponent(assetId) + "/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: comment }),
      });
      setComment("");
      setMessage("Your comment was submitted for moderation and will appear after approval.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Comment could not be submitted.");
    } finally {
      setBusy(false);
    }
  }

  const formatSeconds = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  };

  // A title is free when its price is zero or the playback session says it is not charged.
  const titleIsPaid = Boolean(content) && content!.ratePerMinuteMinor > 0 && sessionPaid !== false;
  const calculatedCostMinor =
    content && titleIsPaid ? Math.floor((content.ratePerMinuteMinor / 60) * elapsedSeconds) : 0;

  useEffect(() => {
    if (content?.title) document.title = `${content.title} | BQ SQWAD TV`;
  }, [content?.title]);

  return (
    <main className="min-h-screen bg-[#030b2a] px-4 py-7 text-white sm:px-6">
      <div className="mx-auto max-w-5xl">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <Link
            to="/"
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap pt-2 text-sm font-bold text-cyan-200"
          >
            <ArrowLeft size={16} /> <span className="sm:hidden">Back</span>
            <span className="hidden sm:inline">Back to BQ SQWAD TV</span>
          </Link>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {/* Reactions: Like & Dislike */}
            <div className="flex items-center rounded-xl border border-white/10 bg-white/5 p-0.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => void handleReaction("like")}
                title="Like"
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                  userReaction === "like"
                    ? "bg-cyan-400 text-slate-950 font-bold"
                    : "text-slate-300 hover:text-white"
                }`}
              >
                <ThumbsUp size={13} className={userReaction === "like" ? "fill-current" : ""} />
                <span>{likeCount}</span>
              </button>
              <div className="h-3 w-px bg-white/10" />
              <button
                type="button"
                onClick={() => void handleReaction("dislike")}
                title="Dislike"
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                  userReaction === "dislike"
                    ? "bg-rose-400 text-slate-950 font-bold"
                    : "text-slate-300 hover:text-white"
                }`}
              >
                <ThumbsDown
                  size={13}
                  className={userReaction === "dislike" ? "fill-current" : ""}
                />
                <span>{dislikeCount}</span>
              </button>
            </div>

            {/* Watch Together / Watch Party */}
            <button
              type="button"
              onClick={() => setPartyModalOpen(true)}
              className="flex items-center gap-1.5 rounded-xl border border-cyan-400/30 bg-cyan-400/10 px-3 py-1.5 text-xs font-bold text-cyan-300 hover:bg-cyan-400/20 transition"
            >
              <Users size={14} />
              <span>Watch Party</span>
            </button>

            {/* Remind Me: schedules a push + in-app reminder for this title */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setReminderMenuOpen((open) => !open)}
                title={
                  reminderActive && reminder
                    ? "Reminder set for " + new Date(reminder.remindAt).toLocaleString()
                    : "Remind me to watch this"
                }
                aria-expanded={reminderMenuOpen}
                className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                  reminderActive
                    ? "border-amber-400/40 bg-amber-400/20 text-amber-300"
                    : "border-white/10 bg-white/5 text-slate-300 hover:text-white"
                }`}
              >
                <Bell size={14} className={reminderActive ? "fill-amber-300" : ""} />
                <span className="hidden sm:inline">
                  {reminderActive ? "Reminder On" : "Remind Me"}
                </span>
              </button>
              {reminderMenuOpen && (
                <div className="absolute left-0 top-full z-30 mt-2 w-64 rounded-2xl border border-white/10 bg-slate-950/95 p-3 text-xs shadow-2xl backdrop-blur">
                  {reminderActive && reminder && (
                    <p className="mb-2 rounded-lg bg-amber-400/10 px-2 py-1.5 text-amber-200">
                      Reminder set for{" "}
                      {new Date(reminder.remindAt).toLocaleString([], {
                        weekday: "short",
                        day: "numeric",
                        month: "short",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </p>
                  )}
                  <p className="mb-1.5 font-semibold text-slate-300">
                    {reminderActive ? "Change reminder" : "Remind me to watch"}
                  </p>
                  <div className="grid gap-1">
                    {reminderPresets().map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        disabled={reminderBusy}
                        onClick={() => void scheduleReminder(preset.at)}
                        className="rounded-lg px-2 py-1.5 text-left text-slate-200 hover:bg-white/10 disabled:opacity-50"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <label className="mt-2 block text-slate-400">
                    Pick a time
                    <input
                      type="datetime-local"
                      value={reminderCustom}
                      onChange={(event) => setReminderCustom(event.target.value)}
                      className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-slate-100"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={reminderBusy || !reminderCustom}
                    onClick={() => {
                      const at = new Date(reminderCustom);
                      if (Number.isNaN(at.getTime())) return;
                      void scheduleReminder(at);
                    }}
                    className="mt-2 w-full rounded-lg bg-amber-400 px-2 py-1.5 font-bold text-slate-950 disabled:opacity-50"
                  >
                    {reminderBusy ? "Saving..." : "Set reminder"}
                  </button>
                  {reminderActive && (
                    <button
                      type="button"
                      disabled={reminderBusy}
                      onClick={() => void cancelReminder()}
                      className="mt-1.5 w-full rounded-lg border border-white/10 px-2 py-1.5 text-slate-300 hover:text-white disabled:opacity-50"
                    >
                      Cancel reminder
                    </button>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleWatchlist}
              aria-label={inWatchlist ? "Remove from Watchlist" : "Add to Watchlist"}
              className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white transition"
            >
              <Bookmark size={14} className={inWatchlist ? "fill-cyan-400 text-cyan-400" : ""} />
              <span>{inWatchlist ? "In Watchlist" : "Add to Watchlist"}</span>
            </button>
            <button
              type="button"
              onClick={handleShare}
              className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white transition"
            >
              {copiedLink ? <Check size={14} className="text-emerald-400" /> : <Share2 size={14} />}
              <span>{copiedLink ? "Link Copied" : "Share"}</span>
            </button>
            <button
              type="button"
              onClick={() => setReportOpen((open) => !open)}
              className="flex items-center gap-1.5 rounded-xl border border-amber-300/20 bg-amber-300/5 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-300/10 transition"
            >
              <AlertTriangle size={14} />
              <span>Report this video</span>
            </button>
          </div>
        </div>

        {reportOpen && (
          <form
            onSubmit={submitCopyrightReport}
            className="mt-5 space-y-3 rounded-2xl border border-amber-300/20 bg-[#111b3b] p-4 sm:p-6"
          >
            <div>
              <h2 className="text-sm font-bold text-amber-100 flex items-center gap-2">
                <AlertTriangle size={16} className="text-amber-400" />
                Report this video (Copyright / Ownership Notice)
              </h2>
              <p className="mt-1 text-xs leading-5 text-slate-300">
                Use this form to file a formal infringement notice. Submitting places this video
                under review and notifies the producer for counter-notice.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <input
                required
                value={reporterName}
                onChange={(e) => setReporterName(e.target.value)}
                placeholder="Reporter full name *"
                className="rounded-lg border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
              />
              <input
                required
                type="email"
                value={reporterEmail}
                onChange={(e) => setReporterEmail(e.target.value)}
                placeholder="Reporter contact email *"
                className="rounded-lg border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
              />
              <input
                value={reporterOrganization}
                onChange={(e) => setReporterOrganization(e.target.value)}
                placeholder="Organization / Studio (optional)"
                className="rounded-lg border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                value={rightsHolderName}
                onChange={(e) => setRightsHolderName(e.target.value)}
                placeholder="Rights holder / Owner name"
                className="rounded-lg border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
              />
              <input
                type="email"
                value={rightsHolderEmail}
                onChange={(e) => setRightsHolderEmail(e.target.value)}
                placeholder="Rights holder contact email"
                className="rounded-lg border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
              />
            </div>
            <textarea
              required
              minLength={10}
              value={workClaimed || rightsBasis}
              onChange={(e) => {
                setWorkClaimed(e.target.value);
                setRightsBasis(e.target.value);
              }}
              placeholder="Identify the copyrighted work claimed to be infringed (title, registration, description) *"
              rows={3}
              className="w-full rounded-lg border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
            />
            <input
              value={proofLinkOrPath}
              onChange={(e) => setProofLinkOrPath(e.target.value)}
              placeholder="Proof link, official catalogue entry or proof file URL (optional)"
              className="w-full rounded-lg border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
            />
            <div className="space-y-2 rounded-xl border border-white/10 bg-[#071336] p-3 text-xs text-slate-300">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  required
                  checked={goodFaithStatement}
                  onChange={(e) => setGoodFaithStatement(e.target.checked)}
                  className="mt-0.5 accent-cyan-400"
                />
                <span>
                  I have a good faith belief that the use of this content is not authorized by the
                  copyright owner, agent, or the law.
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  required
                  checked={reportDeclaration}
                  onChange={(e) => setReportDeclaration(e.target.checked)}
                  className="mt-0.5 accent-cyan-400"
                />
                <span>
                  I confirm under penalty of perjury that the information provided is accurate and
                  that I am the owner or authorized representative.
                </span>
              </label>
            </div>
            <div>
              <input
                required
                value={signature}
                onChange={(e) => setSignature(e.target.value)}
                placeholder="Electronic signature (type full legal name) *"
                className="w-full rounded-lg border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reportBusy}
                className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 disabled:opacity-50 hover:brightness-110"
              >
                {reportBusy ? "Submitting…" : "Submit Report"}
              </button>
            </div>
          </form>
        )}

        {error && (
          <p
            role="alert"
            className="mt-5 rounded-xl border border-rose-300/20 bg-rose-300/5 p-4 text-sm text-rose-200"
          >
            {error}
            {needsTopUp && titleIsPaid && (
              <>
                {" "}
                <Link to="/wallet" className="font-bold underline">
                  Top up
                </Link>
              </>
            )}
            {needsSignIn && (
              <>
                {" "}
                <Link to="/account" className="font-bold underline">
                  Sign in
                </Link>
              </>
            )}
          </p>
        )}

        {content ? (
          <>
            {isPrivatePreview && (
              <div className="mt-6 rounded-xl border border-cyan-400/30 bg-cyan-400/10 p-4 text-sm text-cyan-100">
                <strong>Private preview mode.</strong> This content is visible only through your
                authorised preview link. Playback is unbilled and does not publish the content.
              </div>
            )}
            {/* The free trailer plays first; Watch now starts the paid title. */}
            {content.trailerUrl && !playbackUrl && !sessionId && (
              <TrailerPlayer
                src={content.trailerUrl}
                poster={content.posterUrl}
                title={content.title}
                watchLabel={busy ? "Starting…" : isPrivatePreview ? "Preview now" : "Watch now"}
                watchDisabled={busy || content.deliveryMode !== "bq_hosted"}
                priceNote={
                  titleIsPaid
                    ? "Watching the full title is paid from your wallet."
                    : "The full title is free to watch."
                }
                onWatchNow={() => void startPlayback(hasPromptedResume ? 0 : savedResumeTime)}
              />
            )}
            <section className="mt-7 grid gap-7 rounded-3xl border border-white/10 bg-gradient-to-br from-[#0b286f] to-[#07143d] p-5 text-white sm:grid-cols-[240px_1fr] sm:p-8">
              <div className="relative overflow-hidden rounded-2xl bg-[#020824]">
                {content.posterUrl ? (
                  <img
                    src={content.posterUrl}
                    alt=""
                    className="aspect-[3/4] w-full object-cover"
                  />
                ) : (
                  <div className="grid aspect-[3/4] place-items-center text-cyan-200/60">
                    <Tv2 size={56} />
                  </div>
                )}
                <BrandWatermark />
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-300">
                  {content.category} · {content.contentRating}
                </p>
                <h1 className="mt-3 text-3xl font-black text-white sm:text-4xl">{content.title}</h1>
                {content.producer && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-blue-100/60">By</span>
                    <Link
                      to="/p/$slug"
                      params={{ slug: content.producer.slug }}
                      className="font-semibold text-cyan-200 hover:underline"
                    >
                      {content.producer.name}
                    </Link>
                    {content.producer.blueVerified && (
                      <span
                        className="inline-flex items-center"
                        title="Verified creator"
                        aria-label="Verified creator"
                        role="img"
                      >
                        <BadgeCheck
                          className="h-4 w-4 fill-blue-500 text-white"
                          aria-hidden="true"
                        />
                      </span>
                    )}
                    {content.producer.verified && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full bg-cyan-400/10 px-2 py-1 font-semibold text-cyan-200"
                        title="Producer identity approved"
                      >
                        <BadgeCheck className="h-3.5 w-3.5" /> Verified producer
                      </span>
                    )}
                  </div>
                )}
                <p className="mt-3 text-sm leading-7 text-blue-100/65">{content.description}</p>
                {content.castMembers && content.castMembers.length > 0 && (
                  <div className="mt-4">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-blue-100/70">
                      Cast
                    </h3>
                    <div className="mt-2 flex gap-3 overflow-x-auto pb-1">
                      {content.castMembers.map((member) => (
                        <Link
                          key={member.actorName + "|" + member.characterName}
                          to="/search"
                          search={{ q: member.actorName }}
                          className="w-20 shrink-0 text-center group"
                          title={"See more with " + member.actorName}
                        >
                          <div className="mx-auto h-16 w-16 overflow-hidden rounded-full border border-white/15 bg-white/5 flex items-center justify-center text-base font-bold text-cyan-200">
                            {member.photoUrl ? (
                              <img
                                src={member.photoUrl}
                                alt={member.actorName}
                                className="h-full w-full object-cover"
                                loading="lazy"
                              />
                            ) : (
                              member.actorName.charAt(0)
                            )}
                          </div>
                          <p className="mt-1 line-clamp-2 text-[11px] font-bold text-white group-hover:text-cyan-200">
                            {member.actorName}
                          </p>
                          {member.characterName && (
                            <p className="line-clamp-2 text-[10px] text-blue-100/60">
                              {member.characterName}
                            </p>
                          )}
                        </Link>
                      ))}
                    </div>
                  </div>
                )}
                <p className="mt-4 text-sm text-blue-100/60">Channel: {content.channelId}</p>
                <p className="mt-2 text-sm text-blue-100/60">
                  {content.averageStars.toFixed(1)} / 5 · {content.ratingCount} ratings
                </p>
                <p className="mt-3 text-sm font-bold text-cyan-200">
                  {titleIsPaid
                    ? formatRatePerMinute(content.ratePerMinuteMinor, content.currency) +
                      " per minute"
                    : "Free viewing"}
                </p>

                {/* Resume Prompt Banner if saved point exists */}
                {savedResumeTime > 0 && !sessionId && !hasPromptedResume && (
                  <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-cyan-400/30 bg-cyan-400/10 p-3 text-xs text-cyan-200">
                    <div className="flex items-center gap-2">
                      <RotateCcw size={16} className="text-cyan-300 shrink-0" />
                      <span>Resume playback from {formatSeconds(savedResumeTime)}?</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setHasPromptedResume(true);
                          void startPlayback(savedResumeTime);
                        }}
                        className="rounded-lg bg-cyan-400 px-3 py-1 font-bold text-slate-950 hover:brightness-110"
                      >
                        Resume
                      </button>
                      <button
                        type="button"
                        onClick={() => setHasPromptedResume(true)}
                        className="text-slate-400 hover:text-white"
                      >
                        Start over
                      </button>
                    </div>
                  </div>
                )}

                <div className="mt-5 flex flex-wrap gap-2">
                  <button
                    disabled={busy || Boolean(sessionId) || content.deliveryMode !== "bq_hosted"}
                    onClick={() => void startPlayback(hasPromptedResume ? 0 : savedResumeTime)}
                    className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-5 py-3 text-sm font-extrabold text-[#031039] disabled:opacity-50 hover:brightness-110 transition"
                  >
                    <Play size={16} fill="currentColor" />{" "}
                    {busy ? "Starting…" : isPrivatePreview ? "Preview now" : "Watch now"}
                  </button>
                  {sessionId ? (
                    <button
                      disabled={busy}
                      onClick={() => void endPlayback()}
                      className="rounded-xl border border-white/20 px-5 py-3 text-sm font-bold hover:bg-white/10 transition"
                    >
                      End playback
                    </button>
                  ) : null}
                </div>
                {content.deliveryMode !== "bq_hosted" ? (
                  <p className="mt-3 text-xs text-amber-200/80">
                    External-provider playback is unavailable until its authorized provider adapter
                    is configured and verified.
                  </p>
                ) : null}
                {!content.rightsCurrent ? (
                  <p className="mt-3 text-xs text-amber-200/80">
                    The rights record is not currently verified for playback. The server will block
                    playback until rights are valid.
                  </p>
                ) : null}
                <p className="mt-3 flex items-center gap-2 text-[11px] text-blue-100/40">
                  <ShieldCheck size={14} /> Playback rights and wallet charges are checked by the
                  server.
                </p>
              </div>
            </section>

            {nextEpisode && nextEpisodeCountdown !== null && (
              <div className="fixed bottom-6 right-4 z-[60] w-72 rounded-2xl border border-white/20 bg-black/85 p-4 text-white shadow-2xl">
                <p className="text-[11px] uppercase tracking-wide text-white/60">
                  Next episode in {Math.max(0, nextEpisodeCountdown)}s
                </p>
                <p className="mt-1 truncate text-sm font-bold">
                  {nextEpisode.seasonNumber && nextEpisode.episodeNumber
                    ? `S${nextEpisode.seasonNumber} E${nextEpisode.episodeNumber} · `
                    : ""}
                  {nextEpisode.title}
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={playNextEpisode}
                    className="flex-1 rounded-xl bg-white px-3 py-2 text-xs font-bold text-black"
                  >
                    Play now
                  </button>
                  <button
                    type="button"
                    onClick={() => setNextEpisodeCountdown(null)}
                    className="rounded-xl border border-white/30 px-3 py-2 text-xs font-semibold"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Video Player Section with Batch 5 Controls */}
            {playbackUrl ? (
              <section className="mt-7 rounded-3xl border border-cyan-300/20 bg-[#07143d] text-white p-4 sm:p-6 space-y-4">
                {/* Low Balance Warning */}
                {wallet && titleIsPaid && wallet.balanceMinor / content.ratePerMinuteMinor < 5 ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-amber-200">
                    <div className="flex items-center gap-2.5 text-xs">
                      <AlertTriangle size={18} className="text-amber-400 shrink-0" />
                      <span>
                        <strong>Low balance alert:</strong> Under 5 minutes of viewing credit
                        remaining. Top up to prevent stream interruption.
                      </span>
                    </div>
                    <Link
                      to="/wallet"
                      className="rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-bold text-black hover:bg-amber-300 transition"
                    >
                      Top up
                    </Link>
                  </div>
                ) : null}
                <div
                  ref={playerShellRef}
                  data-testid="player-shell"
                  className={`player-chrome relative overflow-hidden bg-black ${
                    isFullscreen || (phoneLandscape && !!playbackUrl)
                      ? "fixed inset-0 z-[9999] flex h-[100dvh] w-screen items-center justify-center"
                      : "rounded-2xl"
                  }`}
                  onClick={(event) => {
                    // One tap clears the screen; the next tap brings every control back.
                    if ((event.target as HTMLElement).closest("button, a, input")) return;
                    setControlsVisible((visible) => !visible);
                  }}
                  onDoubleClick={(event) => {
                    if ((event.target as HTMLElement).closest("button, a, input")) return;
                    setVideoZoom((zoom) => (zoom > 1 ? 1 : 2));
                  }}
                  onWheel={(event) => {
                    if (!event.ctrlKey) return;
                    setVideoZoom((zoom) =>
                      Math.min(4, Math.max(1, zoom * (event.deltaY < 0 ? 1.1 : 0.9))),
                    );
                  }}
                  onTouchStart={(event) => {
                    if (event.touches.length !== 2) return;
                    const [a, b] = [event.touches[0]!, event.touches[1]!];
                    pinchRef.current = {
                      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
                      zoom: videoZoom,
                    };
                  }}
                  onTouchMove={(event) => {
                    const start = pinchRef.current;
                    if (!start || event.touches.length !== 2 || start.distance === 0) return;
                    const [a, b] = [event.touches[0]!, event.touches[1]!];
                    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
                    setVideoZoom(
                      Math.min(4, Math.max(1, (start.zoom * distance) / start.distance)),
                    );
                  }}
                  onTouchEnd={() => {
                    pinchRef.current = null;
                  }}
                >
                  <BrandWatermark />
                  {content.contentRating && (
                    <div className="absolute right-3 top-3 z-10 rounded-lg border border-white/20 bg-black/80 px-3 py-1.5 text-xs font-bold text-white">
                      AGE RATING: {content.contentRating}
                    </div>
                  )}
                  <HlsVideo
                    statsKind="vod"
                    statsContentId={assetId}
                    ref={videoRef}
                    src={playbackUrl}
                    onStreamError={(text) => setError(text)}
                    autoPlay
                    playsInline
                    className={`${
                      isFullscreen || (phoneLandscape && !!playbackUrl)
                        ? "h-full w-full"
                        : "aspect-video w-full"
                    } bg-black transition-transform duration-150 bq-cc-${playbackPrefs.captionSize} ${
                      fillScreen ? "object-cover" : "object-contain"
                    }`}
                    onLoadedMetadata={(event) => applyAudioPreference(event.currentTarget)}
                    style={{ transform: videoZoom > 1 ? `scale(${videoZoom})` : undefined }}
                    onPlay={() => {
                      playbackStateRef.current = "playing";
                      setVideoPaused(false);
                    }}
                    onPause={() => {
                      playbackStateRef.current = "paused";
                      setVideoPaused(true);
                    }}
                    onTimeUpdate={(event) => setVideoTime(event.currentTarget.currentTime)}
                    onDurationChange={(event) =>
                      setVideoDuration(
                        Number.isFinite(event.currentTarget.duration)
                          ? event.currentTarget.duration
                          : 0,
                      )
                    }
                    onVolumeChange={(event) => setVideoMuted(event.currentTarget.muted)}
                    onWaiting={() => {
                      playbackStateRef.current = "buffering";
                    }}
                    onPlaying={() => {
                      playbackStateRef.current = "playing";
                    }}
                    onEnded={() => {
                      playbackStateRef.current = "ended";
                      void endPlayback();
                      if (nextEpisode) setNextEpisodeCountdown(5);
                    }}
                    onError={() =>
                      setError("This browser could not play the stream. Try a supported browser.")
                    }
                  >
                    {captionUrl ? (
                      <track
                        key={captionUrl}
                        kind="subtitles"
                        src={captionUrl}
                        srcLang={
                          playbackPrefs.subtitleLanguage === "original"
                            ? "und"
                            : playbackPrefs.subtitleLanguage
                        }
                        label={
                          playbackPrefs.subtitleLanguage === "original"
                            ? "Captions"
                            : captionLanguageName(playbackPrefs.subtitleLanguage)
                        }
                        default
                      />
                    ) : null}
                  </HlsVideo>

                  {/* Skip Intro Overlay Button */}
                  {showSkipIntro && (
                    <button
                      type="button"
                      onClick={handleSkipIntro}
                      className="absolute bottom-16 right-6 z-20 flex items-center gap-1.5 rounded-xl border border-white/30 bg-black/80 px-4 py-2 text-xs font-bold text-white shadow-xl hover:bg-white/20 transition"
                    >
                      <FastForward size={14} /> Skip Intro
                    </button>
                  )}

                  {content.bqOriginalMark && (
                    <a
                      href="/p/bq-sqwad-tv"
                      className="absolute left-3 top-3 z-20 inline-flex items-center gap-2 rounded-lg border border-white/15 bg-black/45 px-2.5 py-1.5 opacity-80 transition hover:opacity-100"
                      aria-label="BQ SQWAD TV Original. Learn more about the originality mark."
                    >
                      <img
                        src="/brand/bq-sqwad-tv-logo.png"
                        alt=""
                        aria-hidden="true"
                        className="h-5 w-auto max-w-12 object-contain"
                      />
                      <span className="text-[9px] font-extrabold uppercase tracking-wider text-white">
                        BQ SQWAD TV Original
                      </span>
                      <span className="text-[9px] font-semibold text-cyan-200 underline">
                        Learn more
                      </span>
                    </a>
                  )}
                  {content.producer &&
                    (content.producer.brandOverlayLogoUrl || content.producer.brandOverlayText) && (
                      <div className="pointer-events-none absolute right-3 top-3 z-20 flex max-w-[38%] items-center justify-end gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-1.5 opacity-70">
                        {content.producer.brandOverlayLogoUrl && (
                          <img
                            src={content.producer.brandOverlayLogoUrl}
                            alt=""
                            className="max-h-9 max-w-16 object-contain"
                          />
                        )}
                        {content.producer.brandOverlayText && (
                          <span className="truncate text-[10px] font-bold text-white drop-shadow">
                            {content.producer.brandOverlayText}
                          </span>
                        )}
                      </div>
                    )}
                  {sessionId && (
                    <div className="pointer-events-none absolute bottom-4 left-4 z-10 select-none opacity-30">
                      <span className="font-mono text-[10px] font-semibold text-white/80 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                        Viewer #{sessionId.slice(-6).toUpperCase()}
                      </span>
                    </div>
                  )}
                  {controlsVisible && (
                    <div className="pointer-events-none absolute inset-0 z-30 flex flex-col justify-between bg-gradient-to-b from-black/70 via-black/20 to-black/80">
                      {/* Top: the same actions as above the player, in the same order. */}
                      <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 p-2 pr-28 text-xs font-semibold text-white sm:p-3 sm:pr-40">
                        <button
                          type="button"
                          aria-label="Like this video"
                          onClick={() => void handleReaction("like")}
                          className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 ${
                            userReaction === "like" ? "bg-cyan-400 text-slate-950" : "bg-black/50"
                          }`}
                        >
                          <ThumbsUp
                            size={14}
                            className={userReaction === "like" ? "fill-current" : ""}
                          />
                          {likeCount}
                        </button>
                        <button
                          type="button"
                          aria-label="Dislike this video"
                          onClick={() => void handleReaction("dislike")}
                          className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 ${
                            userReaction === "dislike"
                              ? "bg-rose-400 text-slate-950"
                              : "bg-black/50"
                          }`}
                        >
                          <ThumbsDown
                            size={14}
                            className={userReaction === "dislike" ? "fill-current" : ""}
                          />
                          {dislikeCount}
                        </button>
                        <button
                          type="button"
                          aria-label="Start a watch party"
                          onClick={() => void leaveFullscreenThen(() => setPartyModalOpen(true))}
                          className="flex items-center gap-1 rounded-lg bg-black/50 px-2.5 py-1.5"
                        >
                          <Users size={14} />
                          <span className="hidden sm:inline">Party</span>
                        </button>
                        <button
                          type="button"
                          aria-label={inWatchlist ? "Remove from watch list" : "Save to watch list"}
                          onClick={toggleWatchlist}
                          className="flex items-center gap-1 rounded-lg bg-black/50 px-2.5 py-1.5"
                        >
                          <Bookmark
                            size={14}
                            className={inWatchlist ? "fill-cyan-400 text-cyan-400" : ""}
                          />
                        </button>
                        <button
                          type="button"
                          aria-label="Copy video link"
                          onClick={handleShare}
                          className="flex items-center gap-1 rounded-lg bg-black/50 px-2.5 py-1.5"
                        >
                          {copiedLink ? (
                            <Check size={14} className="text-emerald-400" />
                          ) : (
                            <Share2 size={14} />
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label="Flag this video"
                          onClick={() => void leaveFullscreenThen(() => setReportOpen(true))}
                          className="flex items-center gap-1 rounded-lg bg-black/50 px-2.5 py-1.5 text-amber-200"
                        >
                          <Flag size={14} />
                        </button>
                      </div>

                      {/* Centre: back 10s, play/pause, forward 10s. */}
                      <div className="pointer-events-auto flex items-center justify-center gap-8 text-white">
                        <button
                          type="button"
                          aria-label="Back 10 seconds"
                          onClick={() => seekBy(-10)}
                          className="rounded-full bg-black/40 p-2.5 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]"
                        >
                          <RotateCcw size={24} />
                        </button>
                        <button
                          type="button"
                          aria-label={videoPaused ? "Play video" : "Pause video"}
                          onClick={togglePlayPause}
                          className="rounded-full bg-black/40 p-3 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)] transition hover:bg-black/60"
                        >
                          {videoPaused ? (
                            <Play size={30} strokeWidth={1.5} className="fill-current" />
                          ) : (
                            <Pause size={30} strokeWidth={1.5} className="fill-current" />
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label="Forward 10 seconds"
                          onClick={() => seekBy(10)}
                          className="rounded-full bg-black/40 p-2.5 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.8)]"
                        >
                          <RotateCw size={24} />
                        </button>
                      </div>

                      {/* Bottom: progress, volume, picture-in-picture and full screen. */}
                      <div className="pointer-events-auto flex items-center gap-2 p-2 text-white sm:p-3">
                        <span className="font-mono text-[11px] tabular-nums">
                          {formatSeconds(Math.floor(videoTime))}
                        </span>
                        <input
                          type="range"
                          aria-label="Seek"
                          min={0}
                          max={Math.max(1, videoDuration)}
                          step={1}
                          value={Math.min(videoTime, Math.max(1, videoDuration))}
                          disabled={videoDuration <= 0}
                          onChange={(event) => {
                            if (videoRef.current)
                              videoRef.current.currentTime = Number(event.target.value);
                          }}
                          className="h-1 min-w-0 flex-1 cursor-pointer accent-cyan-400"
                        />
                        <span className="font-mono text-[11px] tabular-nums">
                          {formatSeconds(Math.floor(videoDuration))}
                        </span>
                        <button
                          type="button"
                          aria-label={videoMuted ? "Unmute" : "Mute"}
                          onClick={() => {
                            if (videoRef.current) videoRef.current.muted = !videoRef.current.muted;
                          }}
                          className="rounded-lg p-1.5"
                        >
                          {videoMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
                        </button>
                        <button
                          type="button"
                          aria-label={fillScreen ? "Fit the whole picture" : "Fill the screen"}
                          onClick={() => {
                            setFillScreen((fill) => !fill);
                            setVideoZoom(1);
                          }}
                          className="rounded-lg px-1.5 py-1 text-xs font-semibold"
                        >
                          {fillScreen ? "Fit" : "Fill"}
                        </button>
                        <button
                          type="button"
                          aria-label="Picture in picture mode"
                          onClick={() => void handleTogglePiP()}
                          className="rounded-lg p-1.5"
                        >
                          <PictureInPicture2 size={18} />
                        </button>
                        <button
                          type="button"
                          aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
                          title={isFullscreen ? "Exit full screen" : "Full screen"}
                          onClick={() => void togglePlayerFullscreen()}
                          className="shrink-0 rounded-lg bg-white/15 p-2 hover:bg-white/30"
                        >
                          {isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Per-Second Viewing Meter Transparency */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-cyan-400/20 bg-[#030e28] px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-cyan-400/10 text-cyan-300">
                      <Wallet size={16} />
                    </div>
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Live Viewing Meter
                      </p>
                      <p className="text-xs text-slate-200">
                        Elapsed:{" "}
                        <strong className="tabular-nums font-mono text-cyan-300">
                          {formatSeconds(elapsedSeconds)}
                        </strong>{" "}
                        · Cost:{" "}
                        <strong className="text-white">
                          {money(calculatedCostMinor, content.currency)}
                        </strong>
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleTogglePiP}
                      title="Picture in Picture"
                      aria-label="Picture in picture"
                      className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white"
                    >
                      <PictureInPicture2 size={14} />
                      <span className="hidden sm:inline">PiP</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setReportOpen(true);
                        window.scrollTo({ top: 400, behavior: "smooth" });
                      }}
                      title="Report this video"
                      aria-label="Report this video"
                      className="flex items-center gap-1.5 rounded-xl border border-amber-300/30 bg-amber-300/10 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-300/20 transition"
                    >
                      <AlertTriangle size={14} />
                      <span className="hidden sm:inline">Report</span>
                    </button>

                    {nextEpisodeAvailable && (
                      <button
                        type="button"
                        onClick={playNextEpisode}
                        className="flex items-center gap-1.5 rounded-xl bg-cyan-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:brightness-110"
                      >
                        <FastForward size={14} />
                        <span>Next Episode</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Player Preferences: Speed, Subtitles, Audio, Quality, Sleep Timer */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1">
                  {/* Playback Speed */}
                  <div className="rounded-2xl border border-white/10 bg-[#040f33] p-3 space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <Sliders size={12} /> Speed
                    </label>
                    <select
                      value={playbackSpeed}
                      onChange={(e) => handleSpeedChange(parseFloat(e.target.value))}
                      className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-2.5 py-1 text-xs text-white focus:outline-none"
                    >
                      <option value="0.75">0.75x</option>
                      <option value="1.0">1.0x Normal</option>
                      <option value="1.25">1.25x</option>
                      <option value="1.5">1.5x</option>
                      <option value="2.0">2.0x</option>
                    </select>
                  </div>

                  {/* Subtitles Track */}
                  <div className="rounded-2xl border border-white/10 bg-[#040f33] p-3 space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <Subtitles size={12} /> Subtitles
                    </label>
                    <select
                      value={hasSubtitles ? selectedSubtitle : "off"}
                      onChange={(e) => setSelectedSubtitle(e.target.value)}
                      disabled={!hasSubtitles}
                      aria-label="Subtitles"
                      className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-2.5 py-1 text-xs text-white focus:outline-none disabled:opacity-60"
                    >
                      <option value="off">{hasSubtitles ? "Off" : "None for this title"}</option>
                      <option value="original">On (as uploaded)</option>
                      <optgroup label="Translate automatically">
                        {CAPTION_LANGUAGES.map((language) => (
                          <option key={language.code} value={language.code}>
                            {language.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                    <select
                      value={playbackPrefs.captionSize}
                      onChange={(e) =>
                        updatePlaybackPrefs({
                          captionSize: e.target.value as PlaybackPreferences["captionSize"],
                        })
                      }
                      aria-label="Caption size"
                      className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-2.5 py-1 text-xs text-white focus:outline-none"
                    >
                      <option value="small">Small text</option>
                      <option value="medium">Medium text</option>
                      <option value="large">Large text</option>
                    </select>
                    {captionNote ? (
                      <p className="text-[10px] leading-snug text-blue-100/70" role="status">
                        {captionNote}
                      </p>
                    ) : null}
                  </div>

                  {/* Audio Language */}
                  <div className="rounded-2xl border border-white/10 bg-[#040f33] p-3 space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <Volume2 size={12} /> Audio
                    </label>
                    <select
                      value={selectedAudio}
                      onChange={(e) => setSelectedAudio(e.target.value)}
                      aria-label="Audio language"
                      className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-2.5 py-1 text-xs text-white focus:outline-none"
                    >
                      <option value="original">Original audio</option>
                      {audioOptions.length > 0 ? (
                        <optgroup label="In this title">
                          {audioOptions.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                      <optgroup label="Prefer when a title has it">
                        {CAPTION_LANGUAGES.filter(
                          (language) =>
                            !audioOptions.some((option) => option.value === language.code),
                        ).map((language) => (
                          <option key={language.code} value={language.code}>
                            {language.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>

                  {/* Quality Picker */}
                  <div className="rounded-2xl border border-white/10 bg-[#040f33] p-3 space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <Film size={12} /> Quality
                    </label>
                    <select
                      value={selectedQuality}
                      onChange={(e) => setSelectedQuality(e.target.value)}
                      className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-2.5 py-1 text-xs text-white focus:outline-none"
                    >
                      <option value="auto">Auto Adaptive</option>
                      <option value="1080p">1080p Full HD</option>
                      <option value="720p">720p HD</option>
                      <option value="480p">480p SD</option>
                      <option value="data_saver">Data Saver</option>
                    </select>
                  </div>

                  {/* Sleep Timer */}
                  <div className="rounded-2xl border border-white/10 bg-[#040f33] p-3 space-y-1.5">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                      <Moon size={12} /> Sleep Timer
                    </label>
                    <select
                      value={sleepTimer}
                      onChange={(e) => handleSleepTimerChange(e.target.value)}
                      className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-2.5 py-1 text-xs text-white focus:outline-none"
                    >
                      <option value="off">Off</option>
                      <option value="15">15 Minutes</option>
                      <option value="30">30 Minutes</option>
                      <option value="45">45 Minutes</option>
                      <option value="60">60 Minutes</option>
                    </select>
                  </div>
                </div>

                <p className="text-xs text-blue-100/45">
                  Playback metering uses server heartbeats. Keep this page open while watching.
                </p>
              </section>
            ) : null}

            <section className="mt-7 grid gap-6 lg:grid-cols-2">
              <div className="rounded-3xl border border-white/10 bg-[#07143d] text-white p-6">
                <h2 className="text-xl font-bold">Rate this title</h2>
                <div
                  className="mt-4 flex gap-2"
                  aria-label="Choose a rating from one to five stars"
                >
                  {[1, 2, 3, 4, 5].map((value) => (
                    <button
                      key={value}
                      onClick={() => void rateContent(value)}
                      aria-label={value + " stars"}
                      className={value <= stars ? "text-amber-300" : "text-white/30"}
                    >
                      <Star size={26} fill="currentColor" />
                    </button>
                  ))}
                </div>
              </div>
              <form
                onSubmit={submitComment}
                className="grid gap-3 rounded-3xl border border-white/10 bg-[#07143d] text-white p-6"
              >
                <h2 className="text-xl font-bold">Join the conversation</h2>
                <textarea
                  required
                  minLength={2}
                  maxLength={1500}
                  rows={4}
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  placeholder="Write a respectful comment…"
                  className="rounded-xl border border-white/10 bg-[#030b2a] px-4 py-3 text-sm text-white"
                />
                <button
                  disabled={busy || !comment.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-300 px-4 py-3 text-sm font-extrabold text-[#031039] disabled:opacity-50"
                >
                  <Send size={15} /> Submit for moderation
                </button>
              </form>
            </section>
            <section className="mt-7 rounded-3xl border border-white/10 bg-[#07143d] text-white p-6">
              <h2 className="text-xl font-bold">Viewer comments</h2>
              {comments.length ? (
                <div className="mt-4 divide-y divide-white/10">
                  {comments.map((item) => (
                    <article key={item.id} className="py-4 flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm leading-6 text-blue-100/80">{item.body}</p>
                        <p className="mt-2 text-[11px] text-blue-100/40">
                          {item.viewerNumber} ·{" "}
                          {item.createdAt
                            ? new Date(item.createdAt).toLocaleDateString()
                            : "Recently"}
                        </p>
                      </div>
                      {item.isMine ? null : (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setTargetCommentId(item.id);
                              setCommentReportModalOpen(true);
                            }}
                            title="Report comment"
                            aria-label="Report comment"
                            className="text-slate-400 hover:text-amber-400 transition p-1"
                          >
                            <Flag size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!confirmBlock(item.viewerNumber || "this viewer")) return;
                              try {
                                const note = await blockAuthor("content_comment", item.id);
                                setComments((list) => list.filter((c) => c.id !== item.id));
                                setMessage(note);
                                if (authToken)
                                  void loadCommentsSafely(
                                    assetId,
                                    await getWebAuthHeaders(authToken),
                                  ).then(setComments);
                              } catch (err) {
                                setError(err instanceof Error ? err.message : "Could not block.");
                              }
                            }}
                            title="Block this person"
                            aria-label="Block this person"
                            className="text-slate-400 hover:text-red-400 transition p-1"
                          >
                            <Ban size={13} />
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <p className="mt-3 text-sm text-blue-100/50">No approved comments yet.</p>
              )}
            </section>
            {message ? (
              <p
                role="status"
                className="mt-5 rounded-xl border border-cyan-300/20 bg-cyan-300/5 p-4 text-sm text-cyan-100"
              >
                {message}
              </p>
            ) : null}
          </>
        ) : null}

        {/* Watch Party Modal */}
        {partyModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
            <div className="max-w-md w-full rounded-3xl border border-cyan-400/30 bg-[#07143D] p-6 shadow-2xl">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold flex items-center gap-2 text-cyan-300">
                  <Users size={18} /> Start a Watch Party
                </h3>
                <button
                  onClick={() => setPartyModalOpen(false)}
                  className="text-slate-400 hover:text-white"
                >
                  ✕
                </button>
              </div>
              <p className="text-xs text-slate-300 mb-4 leading-relaxed">
                Watch with friends in sync! You host the room and control playback. Every
                participant is billed individually for their own watch time.
              </p>
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                    Maximum Participants (2 to 50)
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={50}
                    value={partyMaxParticipants}
                    onChange={(e) => setPartyMaxParticipants(parseInt(e.target.value) || 10)}
                    className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="rounded-xl bg-white/5 border border-white/10 p-3 text-xs text-slate-400">
                  <p className="font-bold text-slate-200 mb-1">Kids Safe Mode Protected</p>
                  <p>
                    Restricted content ratings ({content?.contentRating || "G"}) will be enforced
                    for all participants.
                  </p>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setPartyModalOpen(false)}
                    className="rounded-xl border border-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={partyBusy}
                    onClick={() => void handleCreateWatchParty()}
                    className="rounded-xl bg-cyan-400 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-300 disabled:opacity-50 transition"
                  >
                    {partyBusy ? "Creating Room…" : "Create Room & Join"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Comment Report Modal */}
        {commentReportModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
            <form
              onSubmit={submitCommentReport}
              className="max-w-md w-full rounded-3xl border border-amber-400/30 bg-[#07143D] p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold flex items-center gap-2 text-amber-300">
                  <Flag size={18} /> Report Comment
                </h3>
                <button
                  type="button"
                  onClick={() => setCommentReportModalOpen(false)}
                  className="text-slate-400 hover:text-white"
                >
                  ✕
                </button>
              </div>
              <p className="text-xs text-slate-300 mb-4">
                Help us keep BQ SQWAD TV safe and welcoming. Why are you reporting this comment?
              </p>
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                    Reason
                  </label>
                  <select
                    value={commentReportReason}
                    onChange={(e) =>
                      setCommentReportReason(
                        e.target.value as
                          | "harassment"
                          | "hate_speech"
                          | "spam"
                          | "inappropriate"
                          | "spoiler"
                          | "other",
                      )
                    }
                    className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
                  >
                    <option value="harassment">Harassment or Bullying</option>
                    <option value="hate_speech">Hate Speech</option>
                    <option value="spam">Spam or Scam</option>
                    <option value="inappropriate">Inappropriate Content</option>
                    <option value="spoiler">Major Unmarked Spoilers</option>
                    <option value="other">Other Violation</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                    Additional Details (optional)
                  </label>
                  <textarea
                    rows={3}
                    value={commentReportDetails}
                    onChange={(e) => setCommentReportDetails(e.target.value)}
                    placeholder="Describe what is wrong…"
                    className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCommentReportModalOpen(false)}
                    className="rounded-xl border border-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={commentReportBusy}
                    className="rounded-xl bg-amber-400 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50 transition"
                  >
                    {commentReportBusy ? "Submitting…" : "Submit Report"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {/* Watch Party Modal */}
        {partyModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
            <div className="max-w-md w-full rounded-3xl border border-cyan-400/30 bg-[#07143D] p-6 shadow-2xl">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold flex items-center gap-2 text-cyan-300">
                  <Users size={18} /> Start a Watch Party
                </h3>
                <button
                  onClick={() => setPartyModalOpen(false)}
                  className="text-slate-400 hover:text-white"
                >
                  ✕
                </button>
              </div>
              <p className="text-xs text-slate-300 mb-4 leading-relaxed">
                Watch with friends in sync! You host the room and control playback. Every
                participant is billed individually for their own watch time.
              </p>
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                    Maximum Participants (2 to 50)
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={50}
                    value={partyMaxParticipants}
                    onChange={(e) => setPartyMaxParticipants(parseInt(e.target.value) || 10)}
                    className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="rounded-xl bg-white/5 border border-white/10 p-3 text-xs text-slate-400">
                  <p className="font-bold text-slate-200 mb-1">Kids Safe Mode Protected</p>
                  <p>
                    Restricted content ratings ({content?.contentRating || "G"}) will be enforced
                    for all participants.
                  </p>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setPartyModalOpen(false)}
                    className="rounded-xl border border-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={partyBusy}
                    onClick={() => void handleCreateWatchParty()}
                    className="rounded-xl bg-cyan-400 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-300 disabled:opacity-50 transition"
                  >
                    {partyBusy ? "Creating Room…" : "Create Room & Join"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Comment Report Modal */}
        {commentReportModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
            <form
              onSubmit={submitCommentReport}
              className="max-w-md w-full rounded-3xl border border-amber-400/30 bg-[#07143D] p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold flex items-center gap-2 text-amber-300">
                  <Flag size={18} /> Report Comment
                </h3>
                <button
                  type="button"
                  onClick={() => setCommentReportModalOpen(false)}
                  className="text-slate-400 hover:text-white"
                >
                  ✕
                </button>
              </div>
              <p className="text-xs text-slate-300 mb-4">
                Help us keep BQ SQWAD TV safe and welcoming. Why are you reporting this comment?
              </p>
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                    Reason
                  </label>
                  <select
                    value={commentReportReason}
                    onChange={(e) =>
                      setCommentReportReason(
                        e.target.value as
                          | "harassment"
                          | "hate_speech"
                          | "spam"
                          | "inappropriate"
                          | "spoiler"
                          | "other",
                      )
                    }
                    className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
                  >
                    <option value="harassment">Harassment or Bullying</option>
                    <option value="hate_speech">Hate Speech</option>
                    <option value="spam">Spam or Scam</option>
                    <option value="inappropriate">Inappropriate Content</option>
                    <option value="spoiler">Major Unmarked Spoilers</option>
                    <option value="other">Other Violation</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1.5">
                    Additional Details (optional)
                  </label>
                  <textarea
                    rows={3}
                    value={commentReportDetails}
                    onChange={(e) => setCommentReportDetails(e.target.value)}
                    placeholder="Describe what is wrong…"
                    className="w-full rounded-xl border border-white/10 bg-[#030b2a] px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCommentReportModalOpen(false)}
                    className="rounded-xl border border-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/5"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={commentReportBusy}
                    className="rounded-xl bg-amber-400 px-5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50 transition"
                  >
                    {commentReportBusy ? "Submitting…" : "Submit Report"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}
      </div>
    </main>
  );
}
