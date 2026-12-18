import { dismissBackgroundUpload, useBackgroundUploads } from "@/lib/background-uploads";

/** Small corner card showing uploads still running (or just finished) on any console page. */
export function BackgroundUploadsIndicator() {
  const uploads = useBackgroundUploads().filter(
    (job) => job.state === "running" || !job.consumed,
  );
  if (uploads.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-[60] w-72 space-y-2" aria-live="polite">
      {uploads.map((job) => (
        <div
          key={job.id}
          className="rounded-xl border border-border bg-card p-3 text-foreground shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-semibold">
            <a href={job.href} className="truncate hover:underline" title={job.fileName}>
              {job.fileName}
            </a>
            {job.state === "running" ? (
              <span>{job.percent}%</span>
            ) : (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground"
                onClick={() => dismissBackgroundUpload(job.id)}
                aria-label="Dismiss"
              >
                ×
              </button>
            )}
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-border">
            <div
              className={`h-full transition-all duration-300 ${
                job.state === "failed" ? "bg-rose-500" : "bg-primary"
              }`}
              style={{ width: `${job.state === "failed" ? 100 : job.percent}%` }}
            />
          </div>
          {job.state === "done" && (
            <p className="mt-1.5 text-[11px] text-emerald-600">
              Uploaded. Open the upload page to continue.
            </p>
          )}
          {job.state === "failed" && (
            <p className="mt-1.5 text-[11px] text-rose-500">
              Upload stopped. Open the upload page to try again.
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
