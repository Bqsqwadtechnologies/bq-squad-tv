import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Users } from "lucide-react";
import { OpenInAppBanner } from "@/components/OpenInAppBanner";

export const Route = createFileRoute("/watch-party/")({
  head: () => ({ meta: [{ title: "Join a Watch Party — BQ SQWAD TV" }] }),
  component: JoinWatchPartyPage,
});

function JoinWatchPartyPage() {
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function lookUp(rawCode: string) {
    const roomCode = rawCode
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    if (roomCode.length < 4) {
      setMessage("Enter the room code your friend shared with you.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(
        "/api/public/v1/watch-parties?code=" + encodeURIComponent(roomCode),
        { signal: AbortSignal.timeout(20_000) },
      );
      const data = (await response.json().catch(() => ({}))) as {
        id?: string;
        partyId?: string;
        message?: string;
      };
      const partyId = data.id ?? data.partyId;
      if (!response.ok || !partyId) {
        throw new Error(data.message ?? "No active watch party found with this room code.");
      }
      await navigate({ to: "/watch-party/$partyId", params: { partyId } });
    } catch (error) {
      setMessage(
        error instanceof DOMException
          ? "This is taking too long. Check your internet connection and try again."
          : error instanceof Error
            ? error.message
            : "Could not find that watch party.",
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get("code");
    if (fromLink) {
      setCode(fromLink.toUpperCase());
      void lookUp(fromLink);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for links with ?code=
  }, []);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void lookUp(code);
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <OpenInAppBanner appPath="party" label="Join watch parties in the BQ SQWAD TV app." />
      <div className="mx-auto flex max-w-md flex-col gap-6 px-4 py-10">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={16} /> Home
        </Link>
        <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
          <div className="mb-4 flex items-center gap-3">
            <span className="rounded-xl bg-primary/10 p-2 text-primary">
              <Users size={20} />
            </span>
            <div>
              <h1 className="text-lg font-bold">Join a Watch Party</h1>
              <p className="text-xs text-muted-foreground">
                Enter the room code, or open the invite link you were sent.
              </p>
            </div>
          </div>
          <form onSubmit={onSubmit} className="flex flex-col gap-3">
            <input
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="Room code, e.g. K7M2QX"
              autoCapitalize="characters"
              autoComplete="off"
              maxLength={12}
              className="rounded-xl border border-input bg-background px-4 py-3 text-center font-mono text-lg tracking-[0.3em] outline-none focus:border-primary"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              {busy ? "Finding the room…" : "Join"}
            </button>
            {message ? <p className="text-center text-sm text-destructive">{message}</p> : null}
          </form>
        </div>
      </div>
    </main>
  );
}
