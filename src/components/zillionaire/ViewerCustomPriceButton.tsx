import { useState } from "react";
import { BadgePercent, X } from "lucide-react";

export type ViewerCustomPricing =
  | { mode: "percent"; percent: number; expiresAt?: string | null }
  | { mode: "fixed"; currency: string; ratePerMinuteMinor: number; expiresAt?: string | null }
  | null;

function currencyDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

export function describeCustomPricing(pricing: ViewerCustomPricing): string {
  if (!pricing) return "Normal prices";
  const until = pricing.expiresAt
    ? ` until ${new Date(pricing.expiresAt).toLocaleDateString()}`
    : "";
  if (pricing.mode === "percent") {
    return pricing.percent === 0
      ? `Watches free${until}`
      : `Pays ${pricing.percent}% of normal prices${until}`;
  }
  const major = pricing.ratePerMinuteMinor / 10 ** currencyDigits(pricing.currency);
  return `Pays ${pricing.currency} ${major.toLocaleString("en", { maximumFractionDigits: 8 })} per minute${until}`;
}

/** Zillionaire control to give one viewer their own price. */
export function ViewerCustomPriceButton({
  pricing,
  currency,
  busy,
  onSubmit,
}: {
  pricing: ViewerCustomPricing;
  currency: string;
  busy: boolean;
  onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"percent" | "fixed" | "clear">(
    pricing?.mode === "fixed" ? "fixed" : "percent",
  );
  const [percent, setPercent] = useState(
    pricing?.mode === "percent" ? String(pricing.percent) : "50",
  );
  const [rateMajor, setRateMajor] = useState("");
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState("");

  const valid =
    reason.trim().length >= 3 &&
    (mode === "clear" ||
      (mode === "percent" && percent !== "" && Number(percent) >= 0 && Number(percent) <= 1000) ||
      (mode === "fixed" && rateMajor !== "" && Number(rateMajor) >= 0));

  async function save() {
    const payload: Record<string, unknown> = { action: "custom_price", mode, reason };
    if (mode === "percent") payload["percent"] = Number(percent);
    if (mode === "fixed") {
      payload["ratePerMinuteMinor"] = Number(rateMajor) * 10 ** currencyDigits(currency);
    }
    if (mode !== "clear" && until)
      payload["expiresAt"] = new Date(until + "T23:59:59").toISOString();
    await onSubmit(payload);
    setOpen(false);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="px-2.5 py-1.5 bg-violet-600 hover:bg-violet-500 text-white rounded text-xs font-medium flex items-center gap-1"
        title={describeCustomPricing(pricing)}
      >
        <BadgePercent className="w-3.5 h-3.5" />
        <span>Custom Price</span>
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 rounded-xl w-full max-w-md p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <BadgePercent className="w-5 h-5 text-violet-400" /> Custom price for this viewer
              </h3>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-300">
              Now:{" "}
              <span className="font-semibold text-white">{describeCustomPricing(pricing)}</span>. It
              applies to every paid title from the next video they start.
            </p>
            <div className="flex gap-2">
              {(
                [
                  ["percent", "% of normal price"],
                  ["fixed", "Fixed per minute"],
                  ["clear", "Normal prices"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setMode(value)}
                  className={`flex-1 py-2 rounded-lg font-bold border ${
                    mode === value
                      ? "bg-violet-600 text-white border-violet-500"
                      : "bg-slate-950 text-slate-400 border-slate-800"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {mode === "percent" && (
              <label className="block">
                <span className="block font-semibold text-slate-300 mb-1">
                  Percentage of the normal price (0 = free, 50 = half price)
                </span>
                <input
                  type="number"
                  min="0"
                  max="1000"
                  step="any"
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                />
              </label>
            )}
            {mode === "fixed" && (
              <label className="block">
                <span className="block font-semibold text-slate-300 mb-1">
                  Price per minute ({currency}, up to 8 decimals)
                </span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={rateMajor}
                  onChange={(e) => setRateMajor(e.target.value)}
                  placeholder="e.g. 0.5"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                />
              </label>
            )}
            {mode !== "clear" && (
              <label className="block">
                <span className="block font-semibold text-slate-300 mb-1">Ends on (optional)</span>
                <input
                  type="date"
                  value={until}
                  onChange={(e) => setUntil(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
                />
              </label>
            )}
            <label className="block">
              <span className="block font-semibold text-slate-300 mb-1">
                Reason (saved in the audit log)
              </span>
              <textarea
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-white"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !valid}
                onClick={() => void save()}
                className="px-4 py-2 bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white rounded font-bold"
              >
                {busy ? "Saving..." : "Save price"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
