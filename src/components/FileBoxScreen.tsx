import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, HardDrive, Play, RefreshCw, Search, Trash2 } from "lucide-react";
import type { ConsoleAccount } from "@/components/ConsolePageGuard";
import {
  ConsoleShell,
  ConsoleWelcomeBanner,
  ConsoleCard,
  ConsoleStatusBadge,
} from "@/components/ConsoleShell";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";
import {
  friendlyApiError,
  friendlyThrownError,
  isOffline,
  OFFLINE_MESSAGE,
} from "@/lib/friendly-upload-error";

type FileBoxItem = {
  id: string;
  title: string;
  mediaType: string;
  sourceFilename: string | null;
  sizeBytes: number | null;
  status: string;
  contentStatus: string;
  channelId: string | null;
  inRecovery: boolean;
  duplicateFlagged: boolean;
  createdAt: string | null;
  pipeline?: {
    phase:
      "live" | "queued" | "processing" | "failed" | "waiting_for_storage" | "no_source" | "idle";
    stage: string | null;
    percent: number;
    message: string;
    errorCode: string | null;
  };
};

const ACTIVE_PHASES = new Set(["queued", "processing", "waiting_for_storage"]);

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "Size pending";
  if (bytes >= 1_000_000_000) return (bytes / 1_000_000_000).toFixed(2) + " GB";
  return (bytes / 1_000_000).toFixed(1) + " MB";
}

/** Technical reasons (storage, worker codes) are for Zillionaire operators only. */
function pipelineMessage(
  pipeline: NonNullable<FileBoxItem["pipeline"]>,
  consoleType: "zillionaire" | "producer",
): string {
  if (consoleType === "zillionaire") return pipeline.message;
  if (pipeline.phase === "processing") return pipeline.message;
  if (pipeline.phase === "live") return "Live";
  if (pipeline.phase === "failed" || pipeline.phase === "no_source")
    return "Processing didn't finish. Our team has been notified.";
  return "Waiting to start processing.";
}

function statusLabel(item: FileBoxItem): string {
  if (item.inRecovery) return "In deleted content";
  if (item.pipeline?.phase === "live") return "Live";
  if (item.pipeline?.phase === "failed") return "Processing failed";
  if (item.pipeline && ACTIVE_PHASES.has(item.pipeline.phase))
    return `Preparing stream · ${item.pipeline.percent}%`;
  const status = item.status.toLowerCase();
  const processing =
    status.includes("transcod") ||
    status.includes("processing") ||
    status === "uploaded_pending_transcode" ||
    status === "verifying";
  if (status === "failed" || status === "transcode_failed") return "Processing failed";
  // Approved but the stream files are still being made: viewers see it as soon as this ends.
  if ((item.contentStatus === "published" || status === "published") && processing)
    return "Approved · preparing stream";
  if (item.contentStatus === "published" || status === "published") return "Live";
  if (status === "uploading") return "Uploading";
  if (processing) return "Processing";
  if (status === "ready") return "Ready";
  if (status === "pending" || item.contentStatus === "pending_review") return "In review";
  return item.status || "Stored";
}

/**
 * File Box: every uploaded source video, stored once. Videos here are reused
 * (moved into a new listing) instead of being uploaded to another bucket again.
 */
export function FileBoxScreen({
  token,
  account,
  onLock,
  consoleType,
}: {
  token: string;
  account: ConsoleAccount;
  onLock?: () => void;
  consoleType: "zillionaire" | "producer";
}) {
  const activePath = consoleType === "zillionaire" ? "/zillionaire/file-box" : "/producer/file-box";
  const [items, setItems] = useState<FileBoxItem[]>([]);
  const [totalBytes, setTotalBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<FileBoxItem | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editType, setEditType] = useState<"Movie" | "Video" | "Trailer">("Movie");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    if (isOffline()) {
      setError(OFFLINE_MESSAGE);
      setLoading(false);
      return;
    }
    try {
      const headers = await getWebAuthHeaders(token);
      const response = await fetch("/api/public/v1/file-box/", { headers, cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as {
        items?: FileBoxItem[];
        totalBytes?: number;
        code?: string;
        message?: string;
      };
      if (!response.ok) throw new Error(friendlyApiError(response.status, data));
      setItems(data.items ?? []);
      setTotalBytes(data.totalBytes ?? 0);
    } catch (caught) {
      setError(
        friendlyThrownError(caught, "We couldn't open your File Box just now. Please try again."),
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep progress live while any video is still being prepared.
  const anyActive = items.some((item) => item.pipeline && ACTIVE_PHASES.has(item.pipeline.phase));
  useEffect(() => {
    if (!anyActive) return;
    const timer = window.setInterval(async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const headers = await getWebAuthHeaders(token);
        const response = await fetch("/api/public/v1/file-box/", { headers, cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as { items?: FileBoxItem[]; totalBytes?: number };
        setItems(data.items ?? []);
        setTotalBytes(data.totalBytes ?? 0);
      } catch {
        // keep the last known progress
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [anyActive, token]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) =>
      [item.title, item.sourceFilename, item.mediaType, statusLabel(item)].some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(q),
      ),
    );
  }, [items, query]);

  async function preview(item: FileBoxItem) {
    setError("");
    const win = window.open("about:blank", "_blank");
    try {
      const headers = await getWebAuthHeaders(token);
      const response = await fetch("/api/public/v1/preview/grant", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ targetType: "asset", targetId: item.id }),
      });
      const data = (await response.json().catch(() => ({}))) as { previewPath?: string };
      if (!response.ok || !data.previewPath)
        throw new Error("A preview will be available once this video finishes processing.");
      if (win) {
        win.opener = null;
        win.location.replace(data.previewPath);
      } else {
        window.location.assign(data.previewPath);
      }
    } catch (caught) {
      win?.close();
      setError(friendlyThrownError(caught));
    }
  }

  function reuse(item: FileBoxItem) {
    setNotice("");
    if (consoleType === "zillionaire") {
      window.location.assign(
        "/zillionaire/upload-studio?fileBox=" +
          encodeURIComponent(item.id) +
          "&title=" +
          encodeURIComponent(item.title),
      );
      return;
    }
    setEditing(item);
    setEditTitle(item.title);
    setEditType(
      item.mediaType === "Video" || item.mediaType === "Trailer" ? item.mediaType : "Movie",
    );
  }

  async function remove(item: FileBoxItem) {
    const ok = window.confirm(
      `Delete "${item.title}" permanently?\n\nThis removes the video file, its stream files, artwork and its listing from the whole app. It can't be undone.`,
    );
    if (!ok) return;
    if (isOffline()) {
      setError(OFFLINE_MESSAGE);
      return;
    }
    setDeletingId(item.id);
    setError("");
    setNotice("");
    try {
      const headers = await getWebAuthHeaders(token);
      const response = await fetch(
        "/api/public/v1/file-box/" + encodeURIComponent(item.id) + "/delete",
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ confirm: true }),
        },
      );
      const data = (await response.json().catch(() => ({}))) as {
        code?: string;
        message?: string;
        storageWarnings?: string[];
      };
      if (!response.ok) throw new Error(friendlyApiError(response.status, data));
      setItems((current) => current.filter((row) => row.id !== item.id));
      setNotice(
        data.storageWarnings && data.storageWarnings.length > 0
          ? `"${item.title}" was removed from the app. Some stored files could not be reached and will be cleaned up later.`
          : `"${item.title}" was deleted from the app and from storage.`,
      );
      await load();
    } catch (caught) {
      setError(friendlyThrownError(caught, "We couldn't delete that video. Please try again."));
    } finally {
      setDeletingId(null);
    }
  }

  async function saveReuse() {
    if (!editing) return;
    if (!editTitle.trim()) {
      setError("Please enter a title.");
      return;
    }
    if (isOffline()) {
      setError(OFFLINE_MESSAGE);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const headers = await getWebAuthHeaders(token);
      const response = await fetch(
        "/api/public/v1/file-box/" + encodeURIComponent(editing.id) + "/use",
        {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ title: editTitle.trim(), mediaType: editType }),
        },
      );
      const data = (await response.json().catch(() => ({}))) as { code?: string; message?: string };
      if (!response.ok) throw new Error(friendlyApiError(response.status, data));
      setNotice(`"${editTitle.trim()}" now uses the stored copy. Nothing was uploaded again.`);
      setEditing(null);
      await load();
    } catch (caught) {
      setError(friendlyThrownError(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ConsoleShell
      consoleType={consoleType}
      title="File Box"
      tagline="Every uploaded video, stored once."
      account={account}
      activePath={activePath}
      {...(onLock ? { onLock } : {})}
      onRefresh={load}
      isRefreshing={loading}
    >
      <div className="space-y-6">
        <ConsoleWelcomeBanner
          title="Your File Box"
          description="Everything you upload lands here automatically and is stored in the best available storage location. If you need the same video again, reuse it from here instead of uploading it twice."
          badgeText="File Box"
        />

        <ConsoleCard title="Stored videos">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="flex flex-1 items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
              <Search className="h-4 w-4 text-slate-400" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by title or file name…"
                className="w-full bg-transparent text-sm text-white outline-none placeholder:text-slate-500"
              />
            </div>
            <p className="flex items-center gap-2 text-xs text-slate-400">
              <HardDrive className="h-4 w-4" />
              {items.length} video{items.length === 1 ? "" : "s"} · {formatBytes(totalBytes)}
            </p>
          </div>

          {error && (
            <p
              role="alert"
              className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200"
            >
              {error}
            </p>
          )}
          {notice && (
            <p
              role="status"
              className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200"
            >
              {notice}
            </p>
          )}

          {editing && (
            <div className="mb-4 space-y-3 rounded-xl border border-cyan-300/30 bg-cyan-300/10 p-4">
              <p className="text-sm font-bold text-cyan-100">Use "{editing.title}" again</p>
              <label className="block text-xs text-slate-300">
                Title
                <input
                  value={editTitle}
                  onChange={(event) => setEditTitle(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="block text-xs text-slate-300">
                Type
                <select
                  value={editType}
                  onChange={(event) =>
                    setEditType(event.target.value as "Movie" | "Video" | "Trailer")
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="Movie">Movie</option>
                  <option value="Video">Video</option>
                  <option value="Trailer">Trailer</option>
                </select>
              </label>
              <div className="flex gap-3">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveReuse()}
                  className="rounded-lg bg-cyan-300 px-4 py-2 text-xs font-extrabold text-slate-950 disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="text-xs font-semibold text-slate-300 underline"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {loading ? (
            <p className="py-8 text-center text-sm text-slate-400">Opening your File Box…</p>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center">
              <Archive className="mx-auto h-8 w-8 text-slate-500" />
              <p className="mt-3 text-sm text-slate-400">
                {items.length === 0
                  ? "No videos yet. Anything you upload will appear here."
                  : "No videos match your search."}
              </p>
              <a
                href={
                  consoleType === "zillionaire" ? "/zillionaire/upload-studio" : "/producer/upload"
                }
                className="mt-3 inline-block text-xs font-semibold text-cyan-300 underline"
              >
                Go to Upload Studio
              </a>
            </div>
          ) : (
            <ul className="divide-y divide-slate-800">
              {filtered.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-white">{item.title}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      {item.mediaType} · {formatBytes(item.sizeBytes)}
                      {item.createdAt ? " · " + new Date(item.createdAt).toLocaleDateString() : ""}
                    </p>
                    {item.pipeline &&
                    item.pipeline.phase !== "live" &&
                    item.pipeline.phase !== "idle" ? (
                      <div className="mt-2 w-64 max-w-full">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={
                              "h-full transition-all duration-700 " +
                              (item.pipeline.phase === "failed" ||
                              item.pipeline.phase === "no_source"
                                ? "bg-rose-400"
                                : "bg-cyan-300")
                            }
                            style={{
                              width: `${item.pipeline.phase === "failed" || item.pipeline.phase === "no_source" ? 100 : item.pipeline.percent}%`,
                            }}
                          />
                        </div>
                        <p className="mt-1 text-[11px] text-slate-300">
                          {pipelineMessage(item.pipeline, consoleType)}
                        </p>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <ConsoleStatusBadge status={statusLabel(item)} />
                    <button
                      type="button"
                      onClick={() => void preview(item)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Preview
                    </button>
                    {!item.inRecovery && (
                      <button
                        type="button"
                        onClick={() => reuse(item)}
                        className="inline-flex items-center gap-1 rounded-lg bg-cyan-300 px-3 py-1.5 text-xs font-bold text-slate-950"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Use again
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={deletingId === item.id}
                      onClick={() => void remove(item)}
                      aria-label={`Delete ${item.title}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-400/50 px-3 py-1.5 text-xs font-bold text-rose-200 hover:bg-rose-500/15 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {deletingId === item.id ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </ConsoleCard>
      </div>
    </ConsoleShell>
  );
}
