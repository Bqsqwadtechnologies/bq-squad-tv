import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { ConsoleCard } from "@/components/ConsoleShell";

type UploadEvent = {
  id: string;
  createdAt?: string;
  flow?: string | null;
  stage?: string;
  attempt?: string | null;
  outcome?: string;
  storageHost?: string | null;
  httpStatus?: number | null;
  errorKind?: string | null;
  detail?: string | null;
  sentBytes?: number | null;
  totalBytes?: number | null;
};

type CheckResult = {
  destinationId: string;
  label: string;
  storageHost: string | null;
  verdict: "ok" | "browser_blocked" | "upload_rejected" | "not_configured" | "error";
  advice: string;
  cors: { step: string; status?: number };
  browserPreflight: { status: number | null; allowsWebsite: boolean };
  testUpload: { status: number | null; ok: boolean; errorCode?: string };
};

const mb = (bytes?: number | null) =>
  typeof bytes === "number" ? (bytes / 1_048_576).toFixed(1) : "?";

const STAGE: Record<string, string> = {
  intent: "Starting upload",
  cors_setup: "Allowing this website on storage",
  transfer: "Sending to storage",
  relay: "Backup route",
  complete: "Confirming upload",
  storage_check: "Storage check",
};

/**
 * Zillionaire "Upload health": a live check of every storage location phones
 * upload to, and the most recent upload failures with the exact failing step.
 * Shows host names and status codes only, never links or keys.
 */
export function UploadHealthPanel({
  getHeaders,
}: {
  getHeaders: () => Promise<Record<string, string>>;
}) {
  const [events, setEvents] = useState<UploadEvent[]>([]);
  const [results, setResults] = useState<CheckResult[] | null>(null);
  const [allowed, setAllowed] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/public/v1/zillionaire/upload-diagnostics", {
        headers: await getHeaders(),
      });
      if (response.status === 403) {
        setAllowed(false);
        return;
      }
      const body = (await response.json().catch(() => ({}))) as { events?: UploadEvent[] };
      if (response.ok) setEvents(body.events ?? []);
    } catch {
      // Leave the panel as it is; the upload form still works.
    }
  }, [getHeaders]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runCheck() {
    setChecking(true);
    setError(null);
    try {
      const response = await fetch("/api/public/v1/zillionaire/upload-diagnostics", {
        method: "POST",
        headers: await getHeaders(),
      });
      const body = (await response.json().catch(() => ({}))) as {
        results?: CheckResult[];
        message?: string;
      };
      if (!response.ok) throw new Error(body.message || "The storage check could not run.");
      setResults(body.results ?? []);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The storage check could not run.");
    } finally {
      setChecking(false);
    }
  }

  if (!allowed) return null;
  const failures = events.filter((event) => event.outcome === "failed").slice(0, 8);

  return (
    <ConsoleCard
      title="Upload health"
      description="Checks every storage location phones upload to, and shows exactly where recent uploads failed."
    >
      <div className="space-y-4 text-sm">
        <button
          type="button"
          onClick={() => void runCheck()}
          disabled={checking}
          className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white disabled:opacity-60"
        >
          {checking ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Activity className="h-4 w-4" />
          )}
          {checking ? "Checking storage…" : "Check storage now"}
        </button>
        {error ? <p className="text-red-600">{error}</p> : null}
        {results ? (
          <ul className="space-y-2">
            {results.map((result) => (
              <li key={result.destinationId} className="rounded-lg border p-3">
                <div className="flex items-center gap-2 font-semibold">
                  {result.verdict === "ok" ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                  )}
                  {result.label}
                  <span className="font-normal text-muted-foreground">
                    {result.storageHost ?? ""}
                  </span>
                </div>
                <p className="mt-1">{result.advice}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Website permission: {result.cors.step}
                  {result.cors.status ? ` (${result.cors.status})` : ""} · Browser check:{" "}
                  {result.browserPreflight.status ?? "—"}
                  {result.browserPreflight.allowsWebsite ? " allowed" : " blocked"} · Test file:{" "}
                  {result.testUpload.status ?? "—"}
                  {result.testUpload.errorCode ? ` ${result.testUpload.errorCode}` : ""}
                </p>
              </li>
            ))}
          </ul>
        ) : null}
        <div>
          <p className="font-semibold">Recent upload problems</p>
          {failures.length === 0 ? (
            <p className="text-muted-foreground">No upload problems recorded yet.</p>
          ) : (
            <ul className="mt-2 space-y-1">
              {failures.map((event) => (
                <li key={event.id} className="text-xs">
                  <span className="text-muted-foreground">
                    {event.createdAt ? new Date(event.createdAt).toLocaleString() : ""}
                  </span>{" "}
                  · {STAGE[event.stage ?? ""] ?? event.stage}
                  {event.attempt ? ` (${event.attempt})` : ""} · {event.storageHost ?? "—"}
                  {event.httpStatus ? ` · HTTP ${event.httpStatus}` : ""}
                  {event.errorKind ? ` · ${event.errorKind}` : ""}
                  {event.totalBytes
                    ? ` · ${mb(event.sentBytes)} of ${mb(event.totalBytes)} MB`
                    : ""}
                  {event.detail ? ` · ${event.detail}` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </ConsoleCard>
  );
}
