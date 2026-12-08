import { useEffect, useState } from "react";
import { Clock, Film, Loader2, AlertTriangle, CheckCircle2 } from "lucide-react";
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
  lastHeartbeatAt: string | null;
  updatedAt: string | null;
};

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

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/public/v1/zillionaire/video-jobs", {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Processing status is unavailable right now.");
        const json = (await response.json()) as { jobs?: Job[] };
        if (active) {
          setJobs(json.jobs ?? []);
          setError("");
        }
      } catch (caught) {
        if (active)
          setError(caught instanceof Error ? caught.message : "Processing status is unavailable.");
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token]);

  const active = (jobs ?? []).filter((job) => job.status !== "completed").slice(0, 12);
  const now = Date.now();
  const scheduled = (jobs ?? []).filter(
    (job) =>
      job.status === "completed" &&
      job.scheduledPublishAt &&
      Date.parse(job.scheduledPublishAt) > now,
  );

  return (
    <section className="rounded-2xl border border-border bg-card/60 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold flex items-center gap-2">
          <Film className="h-4 w-4 text-cyan-300" /> Video processing
        </h2>
        <span className="text-[10px] text-muted-foreground">Only you can see this</span>
      </div>
      {error && <p className="text-xs text-amber-300">{error}</p>}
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
      <ul className="space-y-2">
        {active.map((job) => {
          const failed = job.status === "failed" || job.assetStatus === "transcode_failed";
          const percent = Math.max(0, Math.min(100, Math.round(job.progress)));
          const stalled =
            !failed &&
            job.status === "queued" &&
            Number.isFinite(Date.parse(job.updatedAt ?? "")) &&
            now - Date.parse(job.updatedAt ?? "") > 15 * 60_000;
          return (
            <li key={job.assetId} className="rounded-xl border border-border/60 p-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold truncate">{job.title}</span>
                <span className={failed ? "text-red-300" : "text-muted-foreground"}>
                  {failed ? "Failed" : `${percent}%`}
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
                  ? `Processing failed${job.lastErrorCode ? ` (${job.lastErrorCode})` : ""}. Retry it from Approvals.`
                  : stalled
                    ? "Still waiting for a worker after 15 minutes. Check Workers in the dashboard."
                    : `${STAGE_LABEL[job.stage ?? job.status] ?? job.stage ?? job.status}${
                        job.queuePosition ? ` · #${job.queuePosition} in line` : ""
                      }`}
                {job.scheduledPublishAt
                  ? ` · Goes live ${describeSchedule(job.scheduledPublishAt)}`
                  : ""}
              </p>
              {stalled && (
                <p className="mt-1 text-[10px] text-amber-300 flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3" /> Not started yet
                </p>
              )}
            </li>
          );
        })}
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
