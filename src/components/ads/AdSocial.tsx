import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MessageCircle, Send, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { getActiveWebIdToken, getWebAuthHeaders } from "@/lib/firebase-web-auth";

type Reaction = "like" | "dislike" | null;
type AdComment = {
  id: string;
  isMine: boolean;
  pending?: boolean;
  body: string;
  viewerNumber: string;
  createdAt: string | null;
};

async function authed(): Promise<HeadersInit | null> {
  const token = await getActiveWebIdToken().catch(() => null);
  if (!token) return null;
  return getWebAuthHeaders(token);
}

const compact = (value: number) =>
  new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);

const stop = (event: { preventDefault(): void; stopPropagation(): void }) => {
  event.preventDefault();
  event.stopPropagation();
};

/** Like, dislike and comment buttons under a video ad. Counts are real and shared by everyone. */
export function AdSocialBar({ adId, adTitle }: { adId: string; adTitle: string }) {
  const [likes, setLikes] = useState(0);
  const [dislikes, setDislikes] = useState(0);
  const [mine, setMine] = useState<Reaction>(null);
  const [comments, setComments] = useState<AdComment[] | null>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setMine(null);
    void (async () => {
      const headers = (await authed()) ?? {};
      const res = await fetch(`/api/public/v1/reactions?targetType=ad&targetId=${adId}`, {
        headers,
      }).catch(() => null);
      if (!alive || !res?.ok) return;
      const data = (await res.json()) as {
        likeCount: number;
        dislikeCount: number;
        userReaction: Reaction;
      };
      setLikes(data.likeCount);
      setDislikes(data.dislikeCount);
      setMine(data.userReaction);
    })();
    return () => {
      alive = false;
    };
  }, [adId]);

  const loadComments = async () => {
    const headers = await authed();
    if (!headers) {
      setComments([]);
      return;
    }
    const res = await fetch(`/api/public/v1/ads/${adId}/comments`, { headers }).catch(() => null);
    setComments(res?.ok ? ((await res.json()) as AdComment[]) : []);
  };

  useEffect(() => {
    setComments(null);
    if (open) void loadComments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adId, open]);

  const react = async (choice: "like" | "dislike") => {
    const headers = await authed();
    if (!headers) {
      setNote("Sign in to like or dislike ads.");
      return;
    }
    const next = mine === choice ? "none" : choice;
    // Show the change at once; the server's counts replace it.
    const before = { likes, dislikes, mine };
    setLikes(likes + (next === "like" ? 1 : 0) - (mine === "like" ? 1 : 0));
    setDislikes(dislikes + (next === "dislike" ? 1 : 0) - (mine === "dislike" ? 1 : 0));
    setMine(next === "none" ? null : next);
    const res = await fetch("/api/public/v1/reactions", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ targetType: "ad", targetId: adId, reaction: next, title: adTitle }),
    }).catch(() => null);
    if (!res?.ok) {
      setLikes(before.likes);
      setDislikes(before.dislikes);
      setMine(before.mine);
      return;
    }
    const data = (await res.json()) as {
      likeCount: number;
      dislikeCount: number;
      userReaction: Reaction;
    };
    setLikes(data.likeCount);
    setDislikes(data.dislikeCount);
    setMine(data.userReaction);
  };

  const button =
    "inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold transition";
  return (
    <>
      <div className="mt-2 flex items-center gap-1" onClick={stop}>
        <button
          type="button"
          onClick={(e) => {
            stop(e);
            void react("like");
          }}
          aria-pressed={mine === "like"}
          aria-label="Like this ad"
          className={`${button} ${mine === "like" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
        >
          <ThumbsUp size={13} fill={mine === "like" ? "currentColor" : "none"} /> {compact(likes)}
        </button>
        <button
          type="button"
          onClick={(e) => {
            stop(e);
            void react("dislike");
          }}
          aria-pressed={mine === "dislike"}
          aria-label="Dislike this ad"
          className={`${button} ${mine === "dislike" ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
        >
          <ThumbsDown size={13} fill={mine === "dislike" ? "currentColor" : "none"} />{" "}
          {compact(dislikes)}
        </button>
        <button
          type="button"
          onClick={(e) => {
            stop(e);
            setOpen(true);
          }}
          aria-label="Comments on this ad"
          className={`${button} ml-auto bg-slate-100 text-slate-700 hover:bg-slate-200`}
        >
          <MessageCircle size={13} />
          {comments && comments.length > 0 ? compact(comments.length) : null}
        </button>
      </div>
      {note ? <p className="mt-1 text-[10px] text-slate-500">{note}</p> : null}
      {open && typeof document !== "undefined"
        ? createPortal(
            <AdCommentsSheet
              adId={adId}
              adTitle={adTitle}
              comments={comments}
              onClose={() => setOpen(false)}
              onPosted={loadComments}
            />,
            document.body,
          )
        : null}
    </>
  );
}

function AdCommentsSheet({
  adId,
  adTitle,
  comments,
  onClose,
  onPosted,
}: {
  adId: string;
  adTitle: string;
  comments: AdComment[] | null;
  onClose: () => void;
  onPosted: () => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useEffect(() => {
    void getActiveWebIdToken()
      .then((t) => setSignedIn(!!t))
      .catch(() => setSignedIn(false));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const post = async () => {
    const body = text.trim();
    if (body.length < 2) return;
    const headers = await authed();
    if (!headers) return;
    setBusy(true);
    setMessage(null);
    const res = await fetch(`/api/public/v1/ads/${adId}/comments`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const err = (await res?.json().catch(() => null)) as { message?: string } | null;
      setMessage(err?.message ?? "Your comment could not be sent. Try again.");
      return;
    }
    setText("");
    setMessage("Sent. It shows to others once it has been reviewed.");
    await onPosted();
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-end justify-center bg-black/50 sm:items-center"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Comments on ${adTitle}`}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-md flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Ad comments
            </p>
            <h2 className="line-clamp-1 text-sm font-bold text-slate-900">{adTitle}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-8 w-8 place-items-center rounded-full hover:bg-slate-100"
            aria-label="Close comments"
          >
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {comments === null ? (
            <p className="text-sm text-slate-500">Loading comments…</p>
          ) : comments.length === 0 ? (
            <p className="text-sm text-slate-500">No comments yet.</p>
          ) : (
            comments.map((c) => (
              <div key={c.id} className="rounded-xl bg-slate-50 px-3 py-2">
                <p className="text-[11px] font-semibold text-slate-500">
                  {c.isMine ? "You" : `Viewer ${c.viewerNumber}`}
                  {c.pending ? " · waiting for review" : ""}
                  {c.createdAt ? ` · ${new Date(c.createdAt).toLocaleDateString()}` : ""}
                </p>
                <p className="whitespace-pre-wrap text-sm text-slate-800">{c.body}</p>
              </div>
            ))
          )}
        </div>
        <div className="border-t border-slate-200 p-3">
          {signedIn === false ? (
            <p className="text-sm text-slate-600">
              <a href="/account" className="font-semibold text-blue-700 underline">
                Sign in
              </a>{" "}
              to comment.
            </p>
          ) : (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void post();
              }}
            >
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={500}
                rows={2}
                placeholder="Write a comment"
                className="min-h-[44px] flex-1 resize-none rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                disabled={busy || text.trim().length < 2}
                className="grid h-11 w-11 place-items-center rounded-xl bg-blue-600 text-white disabled:opacity-40"
                aria-label="Send comment"
              >
                <Send size={16} />
              </button>
            </form>
          )}
          {message ? <p className="mt-2 text-xs text-slate-500">{message}</p> : null}
        </div>
      </div>
    </div>
  );
}
