import { useEffect, useState } from "react";
import { Clock, Film, Loader2, AlertTriangle, CheckCircle2, Trash2 } from "lucide-react";
import { describeSchedule } from "@/lib/title-schedule";

type Job = {
  assetId: string;
  title: string;
  posterUrl: string | null;
  scheduledPublishAt: string | null;
  approvalStatus: string | null;
  assetStatus: string | null;
  status: string;
  stage: string | null;
  progress: number;
  queuePosition: number | null;
  lastErrorCode: string | null;
  lastErrorDetail?: string | null;
  lastHeartbeatAt: string | null;
  workerStatus?: string | null;
  updatedAt: string | null;
};

type WorkerStatus = {
  lastPollAt: string | null;
  outcome: string | null;
  skipped: { assetId: string; code: string }[];
} | null;

const ERROR_HINT: Record<string, string> = {
  NO_STORAGE_CAPACITY: "no streaming storage location has free space",
  STORAGE_CAPACITY_UNAVAILABLE:
    "no streaming storage location is ready (check free space, delivery allowance and health in Storage)",
  HLS_DESTINATION_MISSING: "the streaming storage location is missing",
  HLS_DESTINATION_MISCONFIGURED: "the streaming storage location is not configured",
  FIRESTORE_ERROR: "the database rejected a request",
  WORKER_CLAIM_FAILED: "an unexpected error stopped it starting",
  STORAGE_DOWNLOAD_UNAVAILABLE: "the uploaded file could not be opened from storage",
  STORAGE_BUCKET_MISSING: "the upload storage bucket is missing",
  SOURCE_FILE_MISSING: "the uploaded file is no longer in storage",
};

function describeCode(code: string): string {
  return ERROR_HINT[code] ? `${ERROR_HINT[code]} (${code})` : code;
}

function workerSummary(worker: WorkerStatus, now: number): string | null {
  if (!worker || !worker.lastPollAt) return "The processing worker has not checked in yet.";
  const minutes = Math.max(0, Math.round((now - Date.parse(worker.lastPollAt)) / 60_000));
  const ago = minutes < 1 ? "just now" : `${minutes} min ago`;
  if (minutes > 10) return `The processing worker last checked in ${ago}. It may be stopped.`;
  if (worker.outcome === "paused_spend_limit")
    return `Worker checked in ${ago}: paused because the monthly processing budget is used up.`;
  if (worker.outcome === "start_failed" && worker.skipped.length)
    return `Worker checked in ${ago} but could not start videos: ${describeCode(worker.skipped[0]!.code)}.`;
  return null;
}

const STAGE_LABEL: Record<string, string> = {
  queued: "Waiting for a worker",
  download: "Fetching the upload",
  encode: "Converting for streaming",
  upload: "Saving the stream",
  verify: "Final checks",
  running: "Processing",
};

/** Only shown to Zillionaire operators. Viewers never see processing progress. */
export function ProcessingQueuePanel({ token }: { token: string }) {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState("");
  const [worker, setWorker] = useState<WorkerStatus>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Set<string>>(new Set());

  // Delete any video before it goes live: hidden at once, dropped from the queue,
  // restorable for 30 days from Zillionaire → Movies (Deleted filter).
  const deleteJob = async (job: Job) => {
    if (
      !window.confirm(
        `Delete "${job.title}"? It is removed from the queue and never goes live. You can restore it within 30 days from Movies.`,
      )
    )
      return;
    setDeleting(job.assetId);
    try {
      const response = await fetch(
        `/api/public/v1/zillionaire/content-assets/${encodeURIComponent(job.assetId)}/actions`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            action: "delete",
            reason: "Deleted from the processing queue by Zillionaire.",
          }),
        },
      );
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(data.message || "The video could not be deleted.");
      }
      setRemoved((current) => new Set(current).add(job.assetId));
    } catch (caught) {
      window.alert(caught instanceof Error ? caught.message : "The video could not be deleted.");
    } finally {
      setDeleting(null);
    }
  };

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/public/v1/zillionaire/video-jobs", {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Processing status is unavailable right now.");
        const json = (await response.json()) as { jobs?: Job[]; worker?: WorkerStatus };
        if (active) {
          setJobs(json.jobs ?? []);
          setWorker(json.worker ?? null);
          setError("");
        }
      } catch (caught) {
        if (active)
          setError(caught instanceof Error ? caught.message : "Processing status is unavailable.");
      }
    };
    void load();
    // Every 60s and only while the tab is visible, to protect the Firestore read quota.
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load();
    }, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token]);

  const now = Date.now();
  const inFlight = (jobs ?? []).filter(
    (job) =>
      job.status !== "completed" &&
      job.status !== "cancelled" &&
      job.lastErrorCode !== "TITLE_REMOVED" &&
      !removed.has(job.assetId),
  );
  const isScheduled = (job: Job) =>
    Boolean(job.scheduledPublishAt && Date.parse(job.scheduledPublishAt) > now);
  // Two lines in the queue: titles that go live as soon as they finish, and scheduled titles.
  const active = [
    ...inFlight.filter((job) => !isScheduled(job)),
    ...inFlight.filter(isScheduled),
  ].slice(0, 24);
  const scheduled = (jobs ?? []).filter(
    (job) =>
      job.status === "completed" &&
      !removed.has(job.assetId) &&
      job.scheduledPublishAt &&
      Date.parse(job.scheduledPublishAt) > now,
  );

  const renderJob = (job: Job) => {
    const failed = job.status === "failed" || job.assetStatus === "transcode_failed";
    const percent = Math.max(0, Math.min(100, Math.round(job.progress)));
    const stalled =
      !failed &&
      job.status === "queued" &&
      Number.isFinite(Date.parse(job.updatedAt ?? "")) &&
      now - Date.parse(job.updatedAt ?? "") > 15 * 60_000;
    // A processing job whose worker stopped reporting (no heartbeat) is not really running.
    const silentMinutes = Number.isFinite(Date.parse(job.updatedAt ?? ""))
      ? Math.round((now - Date.parse(job.updatedAt ?? "")) / 60_000)
      : 0;
    const workerSilent = !failed && job.status === "processing" && silentMinutes >= 3;
    return (
      <li key={job.assetId} className="rounded-xl border border-border/60 p-2.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold truncate">{job.title}</span>
          <span className="flex items-center gap-2">
            <span className={failed ? "text-red-300" : "text-muted-foreground"}>
              {failed ? "Failed" : `${percent}%`}
            </span>
            <button
              type="button"
              onClick={() => void deleteJob(job)}
              disabled={deleting === job.assetId}
              aria-label={`Delete ${job.title}`}
              title="Delete this video"
              className="rounded-md p-1 text-red-300 hover:bg-red-500/15 disabled:opacity-50"
            >
              {deleting === job.assetId ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
            </button>
          </span>
        </div>
        <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
          <div
            className={failed ? "h-full bg-red-400" : "h-full bg-cyan-300 transition-all"}
            style={{ width: `${failed ? 100 : percent}%` }}
          />
        </div>
        <p className="mt-1 text-[10px] text-muted-foreground">
          {failed
            ? job.lastErrorCode === "SOURCE_FILE_MISSING"
              ? "The uploaded file is no longer in storage. Upload this video again."
              : `Processing failed${job.lastErrorCode ? ` (${describeCode(job.lastErrorCode)})` : ""}. Retry it from Approvals.`
            : job.status === "queued" && job.lastErrorCode
              ? `Retrying: ${describeCode(job.lastErrorCode)}`
              : workerSilent
                ? `No update from the worker for ${silentMinutes} min. It will be put back in the queue automatically.`
                : stalled
                  ? "Still waiting for a worker after 15 minutes. Check Workers in the dashboard."
                  : `${STAGE_LABEL[job.stage ?? job.status] ?? job.stage ?? job.status}${
                      job.queuePosition ? ` · #${job.queuePosition} in line` : ""
                    }`}
          {job.scheduledPublishAt ? ` · Goes live ${describeSchedule(job.scheduledPublishAt)}` : ""}
        </p>
        {job.lastErrorDetail && (failed || job.status === "queued") && (
          <p className="mt-0.5 break-words text-[10px] text-muted-foreground/80">
            Details: {job.lastErrorDetail}
          </p>
        )}
        {stalled && (
          <p className="mt-1 text-[10px] text-amber-300 flex items-center gap-1">
            <AlertTriangle className="h-3 w-3" /> Not started yet
          </p>
        )}
      </li>
    );
  };

  return (
    <section className="rounded-2xl border border-border bg-card/60 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold flex items-center gap-2">
          <Film className="h-4 w-4 text-cyan-300" /> Video processing
        </h2>
        <span className="text-[10px] text-muted-foreground">Only you can see this</span>
      </div>
      {error && <p className="text-xs text-amber-300">{error}</p>}
      {active.some((job) => job.status === "queued") && workerSummary(worker, now) && (
        <p className="text-xs text-amber-300 flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {workerSummary(worker, now)}
        </p>
      )}
      {jobs === null && !error && (
        <p className="text-xs text-muted-foreground flex items-center gap-2">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
        </p>
      )}
      {jobs !== null && active.length === 0 && scheduled.length === 0 && (
        <p className="text-xs text-muted-foreground flex items-center gap-2">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> Nothing processing right now.
        </p>
      )}
      {active.some((job) => !isScheduled(job)) && (
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Goes live when ready
        </h3>
      )}
      <ul className="space-y-2">{active.filter((job) => !isScheduled(job)).map(renderJob)}</ul>
      {(active.some(isScheduled) || scheduled.length > 0) && (
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-amber-300">
          Scheduled
        </h3>
      )}
      <ul className="space-y-2">
        {active.filter(isScheduled).map(renderJob)}
        {scheduled.map((job) => (
          <li
            key={job.assetId}
            className="rounded-xl border border-border/60 p-2.5 text-xs flex items-center gap-2"
          >
            <Clock className="h-3.5 w-3.5 text-amber-300 shrink-0" />
            <span className="truncate">
              <span className="font-semibold">{job.title}</span> is ready and goes live{" "}
              {describeSchedule(job.scheduledPublishAt)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
