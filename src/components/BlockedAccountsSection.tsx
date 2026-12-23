import { useEffect, useState } from "react";
import { Ban, LoaderCircle } from "lucide-react";
import { listBlockedAccounts, unblockAccount, type BlockedAccount } from "@/lib/user-blocks-client";

/** Settings section listing everyone the viewer blocked (same list as the Android app). */
export function BlockedAccountsSection() {
  const [items, setItems] = useState<BlockedAccount[] | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listBlockedAccounts()
      .then((list) => active && setItems(list))
      .catch((err) => {
        if (!active) return;
        setItems([]);
        setError(err instanceof Error ? err.message : "Could not load blocked people.");
      });
    return () => {
      active = false;
    };
  }, []);

  async function unblock(item: BlockedAccount) {
    setBusyId(item.blockId);
    setError("");
    try {
      await unblockAccount(item.blockId);
      setItems((list) => (list ?? []).filter((b) => b.blockId !== item.blockId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not unblock.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="mt-6 rounded-2xl border border-border bg-card p-5 shadow-sm" id="blocked">
      <h2 className="text-xs font-bold uppercase tracking-wider text-primary">Blocked people</h2>
      <p className="mt-2 text-xs text-muted-foreground">
        You won't see comments or chat messages from people and producers you block. This list is
        the same on the website and the app.
      </p>
      {items === null ? (
        <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle size={16} className="animate-spin" /> Loading…
        </div>
      ) : items.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">You haven't blocked anyone.</p>
      ) : (
        <ul className="mt-4 divide-y divide-border">
          {items.map((item) => (
            <li key={item.blockId} className="flex items-center justify-between gap-3 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                  <Ban size={15} />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{item.label}</p>
                  {item.createdAt ? (
                    <p className="text-xs text-muted-foreground">
                      Blocked {new Date(item.createdAt).toLocaleDateString()}
                    </p>
                  ) : null}
                </div>
              </div>
              <button
                type="button"
                disabled={busyId === item.blockId}
                onClick={() => void unblock(item)}
                className="shrink-0 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
              >
                {busyId === item.blockId ? "…" : "Unblock"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error ? <p className="mt-3 text-xs text-destructive">{error}</p> : null}
    </section>
  );
}
