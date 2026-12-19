import { useState, type FormEvent } from "react";
import { Bookmark, BookmarkCheck, ListPlus, Play, Search, Trash2 } from "lucide-react";
import { getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

export interface PartyQueueItem {
  id: string;
  contentAssetId: string;
  title: string;
  posterUrl: string | null;
  addedByUid: string;
  addedByName: string;
}

interface SearchTitle {
  id: string;
  kind?: "channel" | "title";
  title: string;
  posterUrl: string | null;
  category?: string;
}

interface Props {
  queue: PartyQueueItem[];
  currentTitle: { id: string | null; title: string; posterUrl: string | null };
  canControl: boolean;
  isHost: boolean;
  currentUid: string;
  post: (body: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

/** Saves a title to the viewer's Watch later list, shared by the website and the app. */
async function saveWatchLater(item: { id: string; title: string; posterUrl: string | null }) {
  const token = await restoreWebSession();
  if (!token) throw new Error("Sign in to save titles.");
  const res = await fetch("/api/public/v1/watchlist", {
    method: "POST",
    headers: { "content-type": "application/json", ...(await getWebAuthHeaders(token)) },
    body: JSON.stringify({
      titleId: item.id,
      titleName: item.title,
      ...(item.posterUrl && /^https?:\/\//.test(item.posterUrl)
        ? { posterUrl: item.posterUrl }
        : {}),
    }),
  });
  if (!res.ok) throw new Error("Could not save. Try again.");
}

/** Up next for the room, plus Watch later for anything in it. */
export function WatchPartyUpNext({
  queue,
  currentTitle,
  canControl,
  isHost,
  currentUid,
  post,
}: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchTitle[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState<Record<string, boolean>>({});

  async function search(e: FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setBusy(true);
    setNote("");
    try {
      const token = await restoreWebSession();
      const res = await fetch(
        "/api/public/v1/catalog/search?q=" + encodeURIComponent(q.slice(0, 100)),
        { headers: token ? await getWebAuthHeaders(token) : {}, cache: "no-store" },
      );
      const data = (await res.json().catch(() => ({}))) as { titles?: SearchTitle[] };
      const titles = (data.titles ?? []).slice(0, 8);
      setResults(titles);
      if (titles.length === 0) setNote("No movies found.");
    } catch {
      setNote("Search failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function run(body: Record<string, unknown>, done?: string) {
    setNote("");
    try {
      await post(body);
      if (done) setNote(done);
    } catch (err) {
      setNote(err instanceof Error ? err.message : "That did not work.");
    }
  }

  async function watchLater(item: { id: string; title: string; posterUrl: string | null }) {
    try {
      await saveWatchLater(item);
      setSaved((prev) => ({ ...prev, [item.id]: true }));
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not save.");
    }
  }

  const SaveButton = ({
    item,
  }: {
    item: { id: string; title: string; posterUrl: string | null };
  }) => (
    <button
      type="button"
      onClick={() => void watchLater(item)}
      className="text-[11px] px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 flex items-center gap-1"
      title="Save to Watch later"
    >
      {saved[item.id] ? <BookmarkCheck size={12} /> : <Bookmark size={12} />}
      {saved[item.id] ? "Saved" : "Watch later"}
    </button>
  );

  return (
    <div className="p-3 border-t border-white/10 space-y-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">Up next</h3>
        {currentTitle.id ? (
          <SaveButton
            item={{
              id: currentTitle.id,
              title: currentTitle.title,
              posterUrl: currentTitle.posterUrl,
            }}
          />
        ) : null}
      </div>

      {queue.length === 0 ? (
        <p className="text-xs text-slate-500">Nothing up next. Add a movie below.</p>
      ) : (
        <ul className="space-y-1.5">
          {queue.map((item) => (
            <li key={item.id} className="flex items-center gap-2 bg-white/5 rounded-xl px-2 py-1.5">
              {item.posterUrl ? (
                <img src={item.posterUrl} alt="" className="w-8 h-11 object-cover rounded" />
              ) : null}
              <div className="flex-1 min-w-0">
                <p className="truncate text-xs font-semibold">{item.title}</p>
                <p className="text-[11px] text-slate-500">Added by {item.addedByName}</p>
              </div>
              {canControl ? (
                <button
                  type="button"
                  onClick={() => void run({ action: "queue_play", itemId: item.id })}
                  className="text-[11px] px-2 py-1 rounded-lg bg-cyan-500 text-black font-semibold flex items-center gap-1"
                >
                  <Play size={12} /> Play now
                </button>
              ) : null}
              <SaveButton
                item={{ id: item.contentAssetId, title: item.title, posterUrl: item.posterUrl }}
              />
              {isHost || item.addedByUid === currentUid ? (
                <button
                  type="button"
                  onClick={() => void run({ action: "queue_remove", itemId: item.id })}
                  className="p-1 rounded-lg hover:bg-white/10"
                  title="Remove"
                >
                  <Trash2 size={12} />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={search} className="flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a movie to add"
          className="flex-1 bg-white/5 border border-white/10 rounded-xl px-3 py-1.5 text-xs"
        />
        <button
          type="submit"
          disabled={busy}
          className="px-3 py-1.5 rounded-xl bg-white/10 text-xs flex items-center gap-1"
        >
          <Search size={12} /> {busy ? "…" : "Search"}
        </button>
      </form>
      {results.length > 0 ? (
        <ul className="space-y-1.5">
          {results.map((t) => (
            <li key={t.id} className="flex items-center gap-2">
              <p className="flex-1 truncate text-xs">{t.title}</p>
              <button
                type="button"
                onClick={() =>
                  void run({ action: "queue_add", contentAssetId: t.id }, `Added ${t.title}.`)
                }
                className="text-[11px] px-2 py-1 rounded-lg bg-white/10 flex items-center gap-1"
              >
                <ListPlus size={12} /> Add
              </button>
              <SaveButton item={{ id: t.id, title: t.title, posterUrl: t.posterUrl }} />
            </li>
          ))}
        </ul>
      ) : null}
      {note ? <p className="text-xs text-slate-400">{note}</p> : null}
    </div>
  );
}
