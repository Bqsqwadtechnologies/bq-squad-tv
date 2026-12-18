import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  RELAY_MAX_BYTES,
  UploadHttpError,
  describeTransferFailure,
  relayUpload,
  reportUploadDiagnostic,
  uploadWithProgress,
} from "@/lib/upload-with-progress";
import { PosterAndSchedulePicker } from "@/components/PosterAndSchedulePicker";
import { UploadHealthPanel } from "@/components/UploadHealthPanel";
import { localDateTimeToIso, scheduleProblem } from "@/lib/title-schedule";
import { createFileRoute } from "@tanstack/react-router";
import {
  Archive,
  Film,
  Video,
  Tv,
  UploadCloud,
  Play,
  Search,
  CheckCircle2,
  Clock3,
  Trash2,
  Globe,
  Check,
  X,
  SlidersHorizontal,
  ShieldCheck,
} from "lucide-react";
import { ALL_COUNTRIES } from "@/lib/kyc-country-rules";
import { ConsolePageGuard, type ConsoleAccount } from "@/components/ConsolePageGuard";
import {
  ConsoleShell,
  ConsoleWelcomeBanner,
  ConsoleCard,
  ConsoleStatusBadge,
} from "@/components/ConsoleShell";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";
import {
  OFFLINE_MESSAGE,
  friendlyApiError,
  friendlyThrownError,
  friendlyTransferError,
  isOffline,
  fileBoxDuplicateFrom,
} from "@/lib/friendly-upload-error";
import { computeUploadFingerprint } from "@/lib/media-fingerprint";
import { fastUpload } from "@/lib/multipart-upload";
import {
  beginBackgroundUpload,
  dismissBackgroundUpload,
  failBackgroundUpload,
  finishBackgroundUpload,
  getBackgroundUpload,
  updateBackgroundUpload,
  useBackgroundUpload,
} from "@/lib/background-uploads";

/** The Upload Studio's video upload keeps running if the operator leaves this page. */
const STUDIO_UPLOAD_JOB = "zillionaire-video";
import { prepareVideoForUpload } from "@/lib/prepare-video-upload";
import { isValidProductionYear } from "@/lib/production-year";

type MediaType = "Movie" | "Episode" | "Video";
type UploadRecord = {
  id: string;
  title: string;
  description: string;
  mediaType: string;
  displayState: string;
  rawStatus: string;
  contentStatus: string;
  sourceFilename: string | null;
  masterPlaylistUrl?: string | null;
  failureReason: string | null;
  createdAt: string | null;
  regionAvailability?: {
    mode: "GLOBAL" | "WHITELIST" | "BLACKLIST";
    countries: string[];
  };
  territoryCodes?: string[];
};
type Episode = { id: string; episodeNumber: number; title: string; videoAssetId?: string };
type Season = { id: string; seasonNumber: number; title: string; episodes: Episode[] };
type Series = { id: string; title: string; seasons: Season[] };

export const Route = createFileRoute("/zillionaire/upload-studio")({
  component: UploadStudioRoute,
  head: () => ({
    meta: [
      { title: "Upload Studio | BQ SQWAD TV Zillionaire" },
      {
        name: "description",
        content:
          "Upload movies, series episodes and videos to the private BQ SQWAD TV media library.",
      },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

function UploadStudioRoute() {
  return (
    <ConsolePageGuard
      role="zillionaire"
      requiredModules={["content", "video"]}
      title="Upload Studio"
      description="Upload movies, videos and series episodes directly into the private BQ SQWAD TV media library."
    >
      {({ token, account, onLock }) => (
        <UploadStudioContent token={token} account={account} {...(onLock ? { onLock } : {})} />
      )}
    </ConsolePageGuard>
  );
}

function UploadStudioContent({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ConsoleAccount;
  onLock?: () => void;
}) {
  const [mediaType, setMediaType] = useState<MediaType>("Movie");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [genre, setGenre] = useState("General");
  const [language, setLanguage] = useState("English");
  const [ageRating, setAgeRating] = useState("PG-13");
  const [licenseType, setLicenseType] = useState<"owned" | "licensed" | "public_domain">("owned");
  const [copyrightHolderName, setCopyrightHolderName] = useState("");
  const [productionYear, setProductionYear] = useState(String(new Date().getFullYear()));
  const [posterUrl, setPosterUrl] = useState("");
  const [scheduledLocal, setScheduledLocal] = useState("");
  const [visibilityMode, setVisibilityMode] = useState<"GLOBAL" | "WHITELIST" | "BLACKLIST">(
    "GLOBAL",
  );
  const [visibilityCountries, setVisibilityCountries] = useState<string[]>([]);
  const [ownershipConfirmed, setOwnershipConfirmed] = useState(false);
  const [copyrightConfirmed, setCopyrightConfirmed] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [seriesList, setSeriesList] = useState<Series[]>([]);
  const [seriesId, setSeriesId] = useState("");
  const [seasonId, setSeasonId] = useState("");
  const [episodeNumber, setEpisodeNumber] = useState("1");
  const [uploads, setUploads] = useState<UploadRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // A video already stored in the File Box, reused instead of uploading again.
  const [reuseAsset, setReuseAsset] = useState<{ id: string; title: string } | null>(null);

  // An upload started earlier keeps going while the operator is on other pages; coming back
  // shows its real percentage again, and the list refreshes once it has finished.
  const backgroundUpload = useBackgroundUpload(STUDIO_UPLOAD_JOB);
  useEffect(() => {
    if (!backgroundUpload) return;
    if (backgroundUpload.state === "running") {
      setBusy(true);
      setProgressLabel(`Uploading ${backgroundUpload.fileName}… ${backgroundUpload.percent}%`);
    } else if (backgroundUpload.state === "done") {
      setBusy(false);
      setProgressLabel("Upload complete");
      dismissBackgroundUpload(STUDIO_UPLOAD_JOB);
      void loadData();
    } else if (backgroundUpload.state === "failed") {
      setBusy(false);
      setProgressLabel("");
      if (backgroundUpload.error) setError(backgroundUpload.error);
      dismissBackgroundUpload(STUDIO_UPLOAD_JOB);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backgroundUpload?.state, backgroundUpload?.percent]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const fileBoxId = params.get("fileBox");
    if (fileBoxId && /^[A-Za-z0-9_-]{1,100}$/.test(fileBoxId)) {
      const fileBoxTitle = (params.get("title") || "").slice(0, 200);
      setReuseAsset({ id: fileBoxId, title: fileBoxTitle || "Video from File Box" });
      if (fileBoxTitle) setTitle((current) => current || fileBoxTitle);
    }
  }, []);

  const selectedSeries = seriesList.find((item) => item.id === seriesId) ?? null;
  const selectedSeason = selectedSeries?.seasons.find((item) => item.id === seasonId) ?? null;

  useEffect(() => {
    if (!file) {
      setPreviewUrl("");
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    setPreviewUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  const getHealthHeaders = useCallback(() => getWebAuthHeaders(token), [token]);
  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const headers = await getWebAuthHeaders(token);
      const [uploadResponse, seriesResponse] = await Promise.all([
        fetch("/api/public/v1/zillionaire/upload/", { headers, cache: "no-store" }),
        fetch("/api/public/v1/zillionaire/series/", { headers, cache: "no-store" }),
      ]);
      const uploadData = (await uploadResponse.json()) as {
        uploads?: UploadRecord[];
        error?: string;
      };
      if (!uploadResponse.ok) throw new Error(uploadData.error ?? "Could not load uploaded media.");
      setUploads(uploadData.uploads ?? []);
      if (seriesResponse.ok) {
        const seriesData = (await seriesResponse.json()) as { series?: Series[] };
        const rows = seriesData.series ?? [];
        setSeriesList(rows);
        if (!seriesId && rows[0]) {
          setSeriesId(rows[0].id);
          if (rows[0].seasons?.[0]) setSeasonId(rows[0].seasons[0].id);
        }
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the media library.");
    } finally {
      setLoading(false);
    }
  }, [token, seriesId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredUploads = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return uploads;
    return uploads.filter((item) =>
      [item.title, item.description, item.mediaType, item.displayState, item.sourceFilename].some(
        (value) =>
          String(value ?? "")
            .toLowerCase()
            .includes(query),
      ),
    );
  }, [uploads, searchQuery]);

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    if (!file && !reuseAsset) {
      setError("Choose a video file before uploading.");
      return;
    }
    if (!title.trim()) {
      setError("Enter a title for this content.");
      return;
    }
    if (file && (file.size <= 0 || file.size > 50 * 1024 * 1024 * 1024)) {
      setError("The video must be larger than 0 bytes and no larger than 50 GB.");
      return;
    }
    if (!ownershipConfirmed || !copyrightConfirmed) {
      setError("Confirm that you own or are authorised to distribute this content.");
      return;
    }
    if (
      mediaType === "Episode" &&
      (!selectedSeries || !selectedSeason || !/^\d+$/.test(episodeNumber))
    ) {
      setError("Choose a series, season and valid episode number before uploading.");
      return;
    }
    const yearText = productionYear.trim();
    const year = yearText ? Number(yearText) : undefined;
    if (year !== undefined && (!/^\d{4}$/.test(yearText) || !isValidProductionYear(year))) {
      setError(
        "Production year should be a four-digit year such as " +
          new Date().getFullYear() +
          ", or leave it blank.",
      );
      return;
    }
    const scheduledPublishAt = localDateTimeToIso(scheduledLocal);
    const scheduleIssue = scheduledLocal ? scheduleProblem(scheduledPublishAt || "invalid") : null;
    if (scheduleIssue) {
      setError(scheduleIssue);
      return;
    }
    if (isOffline()) {
      setError(OFFLINE_MESSAGE);
      return;
    }

    if (reuseAsset) {
      await applyFileBoxCopy(reuseAsset, year);
      return;
    }
    if (!file) return;
    let uploadFile: File = file;

    const originalExtension = uploadFile.name.split(".").pop()?.toLowerCase() ?? "";
    const mimeByExtension: Record<string, string> = {
      mp4: "video/mp4",
      mov: "video/quicktime",
      mkv: "video/x-matroska",
      webm: "video/webm",
    };
    // Browser MIME values are inconsistent for MKV/MOV (some Android browsers
    // report application/octet-stream). The allow-listed extension determines the
    // canonical MIME sent to the signed storage upload.
    if (!mimeByExtension[originalExtension]) {
      setError("Use an MP4, MOV, MKV or WebM video file.");
      return;
    }

    setBusy(true);
    // Operators only see the file name and the real percentage, which never moves backwards.
    const shownName = file.name;
    let shownPercent = 0;
    const showPercent = (percent: number) => {
      shownPercent = Math.min(100, Math.max(shownPercent, Math.round(percent)));
      setProgressLabel(`Uploading ${shownName}… ${shownPercent}%`);
      updateBackgroundUpload(STUDIO_UPLOAD_JOB, { percent: shownPercent });
    };
    beginBackgroundUpload({
      id: STUDIO_UPLOAD_JOB,
      fileName: shownName,
      href: "/zillionaire/upload-studio",
    });
    showPercent(0);
    try {
      const headers = await getWebAuthHeaders(token);
      // Make the file play straight after approval with no server converter: MOV/MKV are
      // repackaged as MP4 here in the browser (seconds, no quality change).
      const prepared = await prepareVideoForUpload(uploadFile, (percent, stage) => {
        if (stage !== "checking") showPercent(Math.min(4, Math.round(percent / 25)));
      });
      uploadFile = prepared.file;
      if (prepared.note) setNotice(prepared.note);
      const extension = uploadFile.name.split(".").pop()?.toLowerCase() ?? "";
      const mimeType = mimeByExtension[extension] || "";
      const fileHash = await computeUploadFingerprint(uploadFile);
      const intentBody = {
        title: title.trim(),
        description: description.trim(),
        filename: uploadFile.name,
        sizeBytes: uploadFile.size,
        mimeType,
        ...(fileHash ? { fileHash } : {}),
        transcodeProfile: "standard",
        mediaType,
        genre,
        language,
        ageRating,
        licenseType,
        copyrightHolderName: copyrightHolderName.trim(),
        directPublish: true,
        regionAvailability: {
          mode: visibilityMode,
          countries: visibilityCountries,
        },
        territoryCodes:
          visibilityMode === "WHITELIST" && visibilityCountries.length > 0
            ? visibilityCountries
            : ["*"],
        ...(year !== undefined ? { productionYear: year } : {}),
        ...(posterUrl ? { posterUrl } : {}),
        ...(scheduledPublishAt ? { scheduledPublishAt } : {}),
        ownershipDeclaration: ownershipConfirmed,
        copyrightDeclaration: copyrightConfirmed,
        ...(mediaType === "Episode"
          ? {
              seriesId,
              seasonId,
              episodeNumber: Number(episodeNumber),
            }
          : {}),
      };
      let intent: {
        assetId?: string;
        signedUrl?: string;
        method?: string;
        multipartAvailable?: boolean;
      } = {};
      // First try the storage pool. If the browser can't reach that storage
      // (blocked by its settings), retry once on the primary bucket.
      for (const preferPrimaryStorage of [false, true]) {
        const intentResponse = await fetch("/api/public/v1/storage/intent", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            ...intentBody,
            ...(preferPrimaryStorage ? { preferPrimaryStorage: true } : {}),
          }),
        });
        const created = (await intentResponse.json().catch(() => ({}))) as {
          assetId?: string;
          signedUrl?: string;
          method?: string;
          multipartAvailable?: boolean;
          error?: string;
          issues?: string[];
          message?: string;
        };
        if (!intentResponse.ok || !created.assetId || !created.signedUrl) {
          const duplicate = fileBoxDuplicateFrom(created);
          if (duplicate && duplicate.canReuse) {
            offerFileBoxCopy(duplicate.existingAssetId, duplicate.existingTitle);
            return;
          }
          throw new Error(friendlyApiError(intentResponse.status, created));
        }

        intent = created;
        const attempt = preferPrimaryStorage ? "primary" : "pool";
        try {
          let loadedBytes = 0;
          const storedResponse = await fastUpload({
            target: { kind: "asset", id: created.assetId },
            multipartAvailable: created.multipartAvailable === true,
            file: uploadFile,
            signedUrl: created.signedUrl!,
            method: created.method ?? "PUT",
            // The signed upload URL already encodes the no-overwrite policy.
            // Avoid provider-specific x-upsert headers that can fail B2 CORS preflight.
            putHeaders: { "content-type": mimeType },
            apiHeaders: headers,
            onProgress: (percent, loaded) => {
              loadedBytes = loaded;
              showPercent(4 + percent * 0.91);
            },
          });
          if (!storedResponse.ok) {
            throw new UploadHttpError(
              friendlyTransferError(storedResponse.status),
              storedResponse.status,
              created.signedUrl!,
              loadedBytes,
            );
          }
          break;
        } catch (transferError) {
          if (isOffline()) throw new Error(OFFLINE_MESSAGE);
          void reportUploadDiagnostic(headers, {
            flow: "zillionaire",
            stage: "transfer",
            attempt,
            outcome: "failed",
            assetId: created.assetId,
            ...describeTransferFailure(transferError, created.signedUrl!, uploadFile.size),
          });
          if (!preferPrimaryStorage) {
            // Remove the empty entry the failed attempt left behind (best effort).
            await fetch(
              "/api/public/v1/zillionaire/content-assets/" +
                encodeURIComponent(created.assetId) +
                "/actions",
              {
                method: "POST",
                headers: { ...headers, "content-type": "application/json" },
                body: JSON.stringify({
                  action: "delete",
                  reason: "Upload did not reach storage; retried on another storage location.",
                }),
              },
            ).catch(() => undefined);
            continue;
          }
          // Both direct routes failed. Send the file through our own website,
          // which passes it on to the same private storage.
          if (uploadFile.size > RELAY_MAX_BYTES) throw transferError;
          try {
            await relayUpload({
              target: { assetId: created.assetId },
              file: uploadFile,
              contentType: mimeType,
              headers,
              onProgress: (percent) => showPercent(4 + percent * 0.91),
            });
          } catch (relayError) {
            void reportUploadDiagnostic(headers, {
              flow: "zillionaire",
              stage: "relay",
              attempt: "relay",
              outcome: "failed",
              assetId: created.assetId,
              ...describeTransferFailure(relayError, "", uploadFile.size),
            });
            throw relayError;
          }
          break;
        }
      }
      if (!intent.assetId) throw new Error("The upload could not be started. Please try again.");
      showPercent(97);
      const completeResponse = await fetch("/api/public/v1/storage/complete", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ assetId: intent.assetId }),
      });
      const completed = (await completeResponse.json().catch(() => ({}))) as {
        code?: string;
        message?: string;
        error?: string;
        status?: string;
      };
      if (!completeResponse.ok) {
        const duplicate = fileBoxDuplicateFrom(completed);
        if (duplicate && duplicate.canReuse) {
          offerFileBoxCopy(duplicate.existingAssetId, duplicate.existingTitle);
          return;
        }
        throw new Error(friendlyApiError(completeResponse.status, completed));
      }

      await linkEpisode(headers, intent.assetId);

      setNotice(
        (current) =>
          current ||
          (completed.status === "ready"
            ? "Upload received. The video is live and viewers can watch it now."
            : "Upload received. Viewers can watch it as soon as it is approved."),
      );
      setFile(null);
      setTitle("");
      setDescription("");
      setPosterUrl("");
      setScheduledLocal("");
      setOwnershipConfirmed(false);
      setCopyrightConfirmed(false);
      showPercent(100);
      setProgressLabel(
        completed.status === "ready" ? "Upload complete · live now" : "Upload complete",
      );
      finishBackgroundUpload(STUDIO_UPLOAD_JOB, { assetId: intent.assetId });
      await loadData();
    } catch (caught) {
      setError(friendlyThrownError(caught));
      setProgressLabel("");
      failBackgroundUpload(STUDIO_UPLOAD_JOB, friendlyThrownError(caught));
    } finally {
      setBusy(false);
      // Ended without an upload (e.g. reused an existing File Box video): clear the corner card.
      if (getBackgroundUpload(STUDIO_UPLOAD_JOB)?.state === "running") {
        dismissBackgroundUpload(STUDIO_UPLOAD_JOB);
      }
    }
  }

  function offerFileBoxCopy(assetId: string, existingTitle: string) {
    setReuseAsset({ id: assetId, title: existingTitle });
    setFile(null);
    setError("");
    setProgressLabel("");
    setNotice(
      `This video is already in your File Box as "${existingTitle}", so there's no need to upload it again. Tap "Use File Box copy" to add it with the details above.`,
    );
  }

  async function applyFileBoxCopy(asset: { id: string; title: string }, year: number | undefined) {
    if (isOffline()) {
      setError(OFFLINE_MESSAGE);
      return;
    }
    setBusy(true);
    try {
      const headers = await getWebAuthHeaders(token);
      setProgressLabel("Moving the video from your File Box…");
      const response = await fetch(
        "/api/public/v1/file-box/" + encodeURIComponent(asset.id) + "/use",
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            title: title.trim(),
            description: description.trim(),
            mediaType,
            genre,
            language,
            ageRating,
            ...(year !== undefined ? { productionYear: year } : {}),
            ...(posterUrl ? { posterUrl } : {}),
            ...(localDateTimeToIso(scheduledLocal)
              ? { scheduledPublishAt: localDateTimeToIso(scheduledLocal) }
              : {}),
            ...(mediaType === "Episode"
              ? { seriesId, seasonId, episodeNumber: Number(episodeNumber) }
              : {}),
          }),
        },
      );
      const data = (await response.json().catch(() => ({}))) as {
        code?: string;
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        // The stored copy is gone: drop it so the next try uploads the file fresh.
        if (data.code === "FILE_BOX_SOURCE_MISSING") setReuseAsset(null);
        throw new Error(friendlyApiError(response.status, data));
      }
      await linkEpisode(headers, asset.id);
      setNotice((current) =>
        current && !current.startsWith("This video is already")
          ? current
          : `"${title.trim()}" now uses the copy already in your File Box. Nothing was uploaded twice.`,
      );
      setReuseAsset(null);
      setTitle("");
      setPosterUrl("");
      setScheduledLocal("");
      setDescription("");
      setOwnershipConfirmed(false);
      setCopyrightConfirmed(false);
      setProgressLabel("");
      if (typeof window !== "undefined" && window.location.search.includes("fileBox=")) {
        window.history.replaceState(null, "", window.location.pathname);
      }
      await loadData();
    } catch (caught) {
      setError(friendlyThrownError(caught));
      setProgressLabel("");
    } finally {
      setBusy(false);
    }
  }

  async function linkEpisode(headers: Record<string, string>, assetId: string) {
    if (mediaType === "Episode" && selectedSeries && selectedSeason) {
      const existingEpisode = selectedSeason.episodes?.find(
        (item) => item.episodeNumber === Number(episodeNumber),
      );
      const actionBody = existingEpisode
        ? {
            action: "UPDATE_EPISODE",
            seriesId,
            seasonId,
            episodeId: existingEpisode.id,
            changes: { title: title.trim(), videoAssetId: assetId, status: "DRAFT" },
            reason: "Attached a newly uploaded episode video",
          }
        : {
            action: "CREATE_EPISODE",
            seriesId,
            seasonId,
            episodeNumber: Number(episodeNumber),
            title: title.trim(),
            videoAssetId: assetId,
            durationMinutes: 0,
            status: "DRAFT",
            reason: "Created an episode from the Upload Studio",
          };
      const episodeResponse = await fetch("/api/public/v1/zillionaire/series/", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(actionBody),
      });
      if (!episodeResponse.ok) {
        const episodeError = (await episodeResponse.json().catch(() => ({}))) as { error?: string };
        setNotice(
          "Video saved, but the episode link needs attention: " +
            (episodeError.error ?? "series update failed") +
            ".",
        );
      }
    }
  }

  async function deleteUploadedAsset(asset: UploadRecord) {
    if (!window.confirm(`Move "${asset.title}" to the deleted-content recovery window?`)) return;
    const reason = window.prompt(
      "Enter why this content is being deleted (at least 3 characters):",
    );
    if (!reason || reason.trim().length < 3) {
      setError("A deletion reason of at least 3 characters is required.");
      return;
    }
    setError("");
    try {
      const headers = await getWebAuthHeaders(token);
      const response = await fetch(
        "/api/public/v1/zillionaire/content-assets/" + encodeURIComponent(asset.id) + "/actions",
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ action: "delete", reason: reason.trim() }),
        },
      );
      const data = (await response.json()) as { message?: string; error?: string };
      if (!response.ok)
        throw new Error(data.message || data.error || "Could not delete this content.");
      setNotice(
        `"${asset.title}" was moved to deleted content and can be restored during the recovery window.`,
      );
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete this content.");
    }
  }

  async function editAssetVisibility(asset: UploadRecord) {
    const mode = window
      .prompt(
        "Enter GLOBAL (worldwide), WHITELIST (only selected countries), or BLACKLIST (exclude selected countries):",
        asset.regionAvailability?.mode || "GLOBAL",
      )
      ?.trim()
      .toUpperCase();
    if (!mode || !["GLOBAL", "WHITELIST", "BLACKLIST"].includes(mode)) return;
    let countryCodes: string[] = [];
    if (mode !== "GLOBAL") {
      const current = asset.regionAvailability?.countries?.join(",") || "";
      const raw = window.prompt(
        "Enter ISO two-letter country codes separated by commas (example: US,NG,GB):",
        current,
      );
      if (raw === null) return;
      countryCodes = raw
        .split(",")
        .map((value) => value.trim().toUpperCase())
        .filter(Boolean);
      if (countryCodes.some((country) => !/^[A-Z]{2}$/.test(country))) {
        setError("Enter country codes as two letters separated by commas.");
        return;
      }
      if (mode === "WHITELIST" && countryCodes.length === 0) {
        setError("Select at least one country for limited availability.");
        return;
      }
    }
    try {
      const headers = await getWebAuthHeaders(token);
      const response = await fetch("/api/public/v1/zillionaire/upload/", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          action: "UPDATE_REGION",
          assetId: asset.id,
          regionAvailability: { mode, countries: countryCodes },
        }),
      });
      const data = (await response.json()) as { error?: string; message?: string };
      if (!response.ok)
        throw new Error(data.message || data.error || "Could not update country visibility.");
      setNotice(`Country visibility updated for "${asset.title}".`);
      await loadData();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update country visibility.");
    }
  }

  async function previewUploadedAsset(assetId: string) {
    setError("");
    const previewWindow = window.open("about:blank", "_blank");
    try {
      const headers = await getWebAuthHeaders(token);
      const response = await fetch("/api/public/v1/preview/grant", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ targetType: "asset", targetId: assetId }),
      });
      const data = (await response.json()) as { previewPath?: string; error?: string };
      if (!response.ok || !data.previewPath) {
        throw new Error(data.error ?? "A private preview is not available yet.");
      }
      if (previewWindow) {
        previewWindow.opener = null;
        previewWindow.location.replace(data.previewPath);
      } else {
        window.location.assign(data.previewPath);
      }
    } catch (caught) {
      previewWindow?.close();
      setError(caught instanceof Error ? caught.message : "Could not open the private preview.");
    }
  }

  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="Upload Studio"
      tagline="A simple, secure place to upload movies, series episodes and videos."
      account={account}
      activePath="/zillionaire/upload-studio"
      onLock={onLock}
      onRefresh={loadData}
      isRefreshing={loading}
      searchPlaceholder="Search dashboard pages and features…"
    >
      <div className="space-y-6">
        <ConsoleWelcomeBanner
          title="Upload movies, series and videos"
          description="Choose what you are uploading, select the video file, preview it, and send it to the private media library. You do not need to select a broadcast channel."
          badgeText="Media Library"
        />

        <UploadHealthPanel getHeaders={getHealthHeaders} />

        <ConsoleCard title="New media upload">
          <form onSubmit={handleUpload} className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-3">
              {(
                [
                  { value: "Movie", label: "Movie", detail: "A standalone film", icon: Film },
                  {
                    value: "Episode",
                    label: "Series episode",
                    detail: "Attach to a season",
                    icon: Tv,
                  },
                  { value: "Video", label: "Video", detail: "Other video content", icon: Video },
                ] as const
              ).map((option) => {
                const Icon = option.icon;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setMediaType(option.value)}
                    className={`rounded-xl border p-4 text-left transition ${mediaType === option.value ? "border-cyan-400 bg-cyan-400/10" : "border-slate-700 bg-slate-900/50 hover:border-slate-500"}`}
                  >
                    <Icon className="mb-2 h-5 w-5 text-cyan-300" />
                    <span className="block text-sm font-bold text-white">{option.label}</span>
                    <span className="mt-1 block text-xs text-slate-400">{option.detail}</span>
                  </button>
                );
              })}
            </div>

            {mediaType === "Episode" && (
              <div className="grid gap-3 rounded-xl border border-slate-700 bg-slate-900/40 p-4 sm:grid-cols-3">
                <label className="text-xs font-semibold text-slate-300">
                  Series
                  <select
                    value={seriesId}
                    onChange={(event) => {
                      const nextId = event.target.value;
                      setSeriesId(nextId);
                      const nextSeries = seriesList.find((item) => item.id === nextId);
                      setSeasonId(nextSeries?.seasons?.[0]?.id ?? "");
                    }}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                  >
                    <option value="">Select series</option>
                    {seriesList.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-300">
                  Season
                  <select
                    value={seasonId}
                    onChange={(event) => setSeasonId(event.target.value)}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                  >
                    <option value="">Select season</option>
                    {selectedSeries?.seasons?.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title || `Season ${item.seasonNumber}`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-300">
                  Episode number
                  <input
                    type="number"
                    min="1"
                    value={episodeNumber}
                    onChange={(event) => setEpisodeNumber(event.target.value)}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                  />
                </label>
                {seriesList.length === 0 && (
                  <p className="text-xs text-amber-300 sm:col-span-3">
                    Create a series and season first in{" "}
                    <a className="underline" href="/zillionaire/series">
                      Series & seasons
                    </a>
                    .
                  </p>
                )}
                {seriesList.length > 0 && !selectedSeries?.seasons?.length && (
                  <p className="text-xs text-amber-300 sm:col-span-3">
                    This series has no seasons yet. Add one in{" "}
                    <a className="underline" href="/zillionaire/series">
                      Series & seasons
                    </a>
                    .
                  </p>
                )}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-300 sm:col-span-2">
                Content title
                <input
                  required
                  maxLength={200}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Enter movie, episode or video title"
                  className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white placeholder:text-slate-500"
                />
              </label>
              <label className="text-xs font-semibold text-slate-300 sm:col-span-2">
                Description (optional)
                <textarea
                  rows={2}
                  maxLength={5000}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="Briefly describe this content"
                  className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white"
                />
              </label>
            </div>

            <div className="rounded-xl border border-cyan-400/20 bg-cyan-400/5 p-4">
              <div className="mb-3 flex items-center gap-2">
                <Globe className="h-4 w-4 text-cyan-300" />
                <div>
                  <p className="text-sm font-bold text-white">Country visibility</p>
                  <p className="text-xs text-slate-400">
                    Choose where viewers can or cannot watch this video. You can change this later.
                  </p>
                </div>
              </div>
              <label className="block text-xs font-semibold text-slate-300">
                Availability rule
                <select
                  value={visibilityMode}
                  onChange={(event) =>
                    setVisibilityMode(event.target.value as typeof visibilityMode)
                  }
                  className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                >
                  <option value="GLOBAL">Available worldwide</option>
                  <option value="WHITELIST">Available only in selected countries</option>
                  <option value="BLACKLIST">Available worldwide except selected countries</option>
                </select>
              </label>
              {visibilityMode !== "GLOBAL" && (
                <div className="mt-3">
                  <label className="mb-2 block text-xs font-semibold text-slate-300">
                    Select countries
                  </label>
                  <select
                    multiple
                    value={visibilityCountries}
                    onChange={(event) =>
                      setVisibilityCountries(
                        Array.from(event.target.selectedOptions, (option) => option.value),
                      )
                    }
                    className="min-h-40 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    aria-label="Select countries for video visibility"
                  >
                    {ALL_COUNTRIES.map((country) => (
                      <option key={country.code} value={country.code}>
                        {country.name} ({country.code})
                      </option>
                    ))}
                  </select>
                  <p className="mt-2 text-[11px] text-slate-500">
                    {visibilityCountries.length
                      ? `${visibilityCountries.length} country${visibilityCountries.length === 1 ? "" : "ies"} selected`
                      : "No countries selected"}
                    . Use Ctrl or Cmd to select multiple countries.
                  </p>
                  {visibilityMode === "WHITELIST" && visibilityCountries.length === 0 && (
                    <p className="mt-2 text-xs text-amber-300">
                      Select at least one country for limited availability.
                    </p>
                  )}
                </div>
              )}
              <p className="mt-3 flex items-start gap-2 text-[11px] text-slate-400">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-300" />
                Owner uploads are processed and rights-checked before direct publication. Producer
                videos remain in review until approved.
              </p>
            </div>

            <details className="rounded-xl border border-slate-700 bg-slate-900/30 p-4">
              <summary className="cursor-pointer text-xs font-bold text-cyan-200">
                Optional details · genre, language, rating and rights information
              </summary>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label className="text-xs font-semibold text-slate-300">
                  Genre
                  <input
                    maxLength={100}
                    value={genre}
                    onChange={(event) => setGenre(event.target.value)}
                    placeholder="Drama, comedy, sports…"
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white"
                  />
                </label>
                <label className="text-xs font-semibold text-slate-300">
                  Language
                  <input
                    maxLength={50}
                    value={language}
                    onChange={(event) => setLanguage(event.target.value)}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white"
                  />
                </label>
                <label className="text-xs font-semibold text-slate-300">
                  Age rating
                  <select
                    value={ageRating}
                    onChange={(event) => setAgeRating(event.target.value)}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white"
                  >
                    <option value="G">All ages</option>
                    <option value="TV-Y7">7+</option>
                    <option value="PG-13">13+</option>
                    <option value="16">16+</option>
                    <option value="18">18+</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-300">
                  Rights type
                  <select
                    value={licenseType}
                    onChange={(event) => setLicenseType(event.target.value as typeof licenseType)}
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white"
                  >
                    <option value="owned">Owned by us</option>
                    <option value="licensed">Licensed</option>
                    <option value="public_domain">Public domain</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-300">
                  Copyright holder
                  <input
                    maxLength={150}
                    value={copyrightHolderName}
                    onChange={(event) => setCopyrightHolderName(event.target.value)}
                    placeholder="Optional · defaults to BQ SQWAD TV"
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white"
                  />
                </label>
                <label className="text-xs font-semibold text-slate-300">
                  Production year
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder={String(new Date().getFullYear())}
                    value={productionYear}
                    onChange={(event) =>
                      setProductionYear(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))
                    }
                    className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-sm text-white"
                  />
                </label>
              </div>
            </details>

            <div className="rounded-xl border border-slate-700 bg-slate-900/40 p-3 text-slate-200">
              <PosterAndSchedulePicker
                getHeaders={() => getWebAuthHeaders(token)}
                posterUrl={posterUrl}
                onPosterUrl={setPosterUrl}
                scheduledLocal={scheduledLocal}
                onScheduledLocal={setScheduledLocal}
                disabled={busy}
              />
            </div>

            <label className="flex items-start gap-3 rounded-xl border border-slate-700 bg-slate-900/40 p-3 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={ownershipConfirmed}
                onChange={(event) => setOwnershipConfirmed(event.target.checked)}
                className="mt-0.5"
              />
              <span>
                I confirm that BQ SQWAD TV or the submitting account owns this content or has
                permission to distribute it.
              </span>
            </label>
            <label className="flex items-start gap-3 rounded-xl border border-slate-700 bg-slate-900/40 p-3 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={copyrightConfirmed}
                onChange={(event) => setCopyrightConfirmed(event.target.checked)}
                className="mt-0.5"
              />
              <span>
                I confirm that the upload does not knowingly infringe another party's copyright.
                Publication remains subject to rights review.
              </span>
            </label>

            {reuseAsset ? (
              <div className="rounded-xl border-2 border-cyan-300/40 bg-cyan-300/10 p-5">
                <p className="flex items-center gap-2 text-sm font-bold text-cyan-100">
                  <Archive className="h-4 w-4" />
                  Using "{reuseAsset.title}" from your File Box
                </p>
                <p className="mt-2 text-xs text-slate-300">
                  This video is already stored, so it won't be uploaded or copied again. Fill in the
                  details above and tap "Use File Box copy".
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setReuseAsset(null);
                    setNotice("");
                  }}
                  className="mt-3 text-xs font-semibold text-cyan-300 underline"
                >
                  Choose a different video file instead
                </button>
              </div>
            ) : (
              <div className="rounded-xl border-2 border-dashed border-slate-700 bg-slate-900/30 p-5">
                <label className="block text-xs font-bold text-slate-200">
                  Video file (MP4, MOV, MKV or WebM · up to 50 GB)
                  <input
                    key={file ? file.name : "empty"}
                    type="file"
                    accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.mkv,.webm"
                    onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                    className="mt-3 block w-full text-xs text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-cyan-300 file:px-4 file:py-2 file:font-bold file:text-slate-950"
                  />
                </label>
                {file && (
                  <p className="mt-3 text-xs text-slate-400">
                    {file.name} · {(file.size / (1024 * 1024)).toFixed(1)} MB
                  </p>
                )}
                {previewUrl && (
                  <div className="mt-4 overflow-hidden rounded-xl border border-slate-700 bg-black">
                    <video src={previewUrl} controls playsInline className="aspect-video w-full" />
                  </div>
                )}
              </div>
            )}

            {error && (
              <p
                role="alert"
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200"
              >
                {error}
              </p>
            )}
            {notice && (
              <p
                role="status"
                className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200"
              >
                {notice}
              </p>
            )}
            {progressLabel && (
              <p className="flex items-center gap-2 text-xs text-cyan-200">
                <Clock3 className="h-4 w-4" />
                {progressLabel}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="flex flex-wrap gap-4">
                <a
                  href="/zillionaire/series"
                  className="text-xs font-semibold text-cyan-300 underline"
                >
                  Manage series and seasons
                </a>
                <a
                  href="/zillionaire/file-box"
                  className="text-xs font-semibold text-cyan-300 underline"
                >
                  Open File Box
                </a>
              </span>
              <button
                type="submit"
                disabled={busy || (!file && !reuseAsset)}
                className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-5 py-3 text-sm font-extrabold text-slate-950 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {reuseAsset ? <Archive className="h-4 w-4" /> : <UploadCloud className="h-4 w-4" />}
                {busy
                  ? reuseAsset
                    ? "Saving…"
                    : "Uploading…"
                  : reuseAsset
                    ? "Use File Box copy"
                    : "Upload media"}
              </button>
            </div>
          </form>
        </ConsoleCard>

        <ConsoleCard title="Uploaded media">
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
            <Search className="h-4 w-4 text-slate-400" />
            <input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search your uploads…"
              className="w-full bg-transparent text-sm text-white outline-none placeholder:text-slate-500"
            />
          </div>
          {loading ? (
            <p className="py-8 text-center text-sm text-slate-400">Loading media library…</p>
          ) : filteredUploads.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-400">
              No uploads found. Your uploaded movies, series episodes and videos will appear here.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {filteredUploads.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-white">{item.title}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      {item.mediaType} · {item.sourceFilename || "Video file"} ·{" "}
                      {item.createdAt
                        ? new Date(item.createdAt).toLocaleString()
                        : "Date unavailable"}
                    </p>
                    {item.regionAvailability && (
                      <p className="mt-1 text-[11px] text-cyan-300">
                        Visibility:{" "}
                        {item.regionAvailability.mode === "GLOBAL"
                          ? "Worldwide"
                          : item.regionAvailability.mode === "WHITELIST"
                            ? `Only ${item.regionAvailability.countries.length} selected countries`
                            : `Worldwide except ${item.regionAvailability.countries.length} selected countries`}
                      </p>
                    )}
                    {item.failureReason && (
                      <p className="mt-1 text-xs text-rose-300">{item.failureReason}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <ConsoleStatusBadge
                      status={
                        item.rawStatus === "failed"
                          ? "failed"
                          : item.rawStatus === "ready"
                            ? "active"
                            : "pending"
                      }
                      label={item.displayState}
                    />
                    <button
                      type="button"
                      onClick={() => void editAssetVisibility(item)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/30 px-3 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-400/10"
                      aria-label={`Edit country visibility for ${item.title}`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" /> Countries
                    </button>
                    {item.rawStatus === "ready" && item.masterPlaylistUrl ? (
                      <button
                        type="button"
                        onClick={() => void previewUploadedAsset(item.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/30 px-3 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-400/10"
                      >
                        <Play className="h-3.5 w-3.5" /> Preview
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                        <Clock3 className="h-3.5 w-3.5" />
                        Preview available when a playable manifest is ready
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void deleteUploadedAsset(item)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/30 px-3 py-2 text-xs font-bold text-rose-300 hover:bg-rose-400/10"
                      aria-label={`Delete ${item.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="mt-4 flex items-center gap-2 text-xs text-slate-500">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            Uploads are private until processing, rights review and publication checks are complete.
          </div>
        </ConsoleCard>
      </div>
    </ConsoleShell>
  );
}
