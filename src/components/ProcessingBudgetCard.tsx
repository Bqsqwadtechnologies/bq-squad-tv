import { useEffect, useState } from "react";
import { Wallet } from "lucide-react";

type Snapshot = {
  month: string;
  estimatedCostUsd: number;
  monthlyLimitUsd: number;
  override: boolean;
  guardEnabled: boolean;
  pauseNewJobs: boolean;
};

/** Zillionaire owner only: set the monthly video processing budget. */
export function ProcessingBudgetCard({ token }: { token: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [limit, setLimit] = useState("");
  const [noLimit, setNoLimit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch("/api/public/v1/zillionaire/config/modal-spend", {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (response.status === 403) {
          if (active) setHidden(true);
          return;
        }
        if (!response.ok) throw new Error();
        const data = (await response.json()) as Snapshot;
        if (!active) return;
        setSnapshot(data);
        setLimit(String(data.monthlyLimitUsd));
        setNoLimit(data.override);
      } catch {
        if (active) setMessage("The processing budget could not be loaded right now.");
      }
    })();
    return () => {
      active = false;
    };
  }, [token]);

  async function save() {
    const value = Number(limit);
    if (!Number.isFinite(value) || value < 1 || value > 1000) {
      setMessage("Enter a budget between $1 and $1,000.");
      return;
    }
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/public/v1/zillionaire/config/modal-spend", {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          monthlyLimitUsd: value,
          override: noLimit,
          reason: "Updated from the Zillionaire overview",
        }),
      });
      const data = (await response.json()) as Snapshot & { message?: string };
      if (!response.ok) throw new Error(data.message || "The budget could not be saved.");
      setSnapshot(data);
      setMessage("Budget saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The budget could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  if (hidden) return null;
  const used = snapshot ? snapshot.estimatedCostUsd : 0;
  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
      <div className="flex items-center gap-2">
        <Wallet className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-bold">Monthly video processing budget</h2>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {snapshot
          ? `Used this month: $${used.toFixed(2)} of $${snapshot.monthlyLimitUsd.toFixed(2)}.${
              snapshot.pauseNewJobs ? " New processing is paused until you raise the budget." : ""
            }`
          : "Loading…"}
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-xs font-semibold">
          Budget (USD per month)
          <input
            type="number"
            min={1}
            max={1000}
            step={1}
            inputMode="decimal"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
            disabled={!snapshot || noLimit}
            className="w-32 rounded-xl border border-input bg-background px-3 py-2 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 pb-2 text-xs">
          <input
            type="checkbox"
            checked={noLimit}
            onChange={(event) => setNoLimit(event.target.checked)}
            disabled={!snapshot}
          />
          Don&apos;t pause processing (no limit)
        </label>
        <button
          type="button"
          onClick={() => void save()}
          disabled={!snapshot || saving}
          className="rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save budget"}
        </button>
      </div>
      {message && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {message}
        </p>
      )}
    </section>
  );
}
