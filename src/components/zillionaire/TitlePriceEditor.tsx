import { useEffect, useState } from "react";
import { BadgeDollarSign, Loader2, X } from "lucide-react";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";
import { centsToDollarsInput, dollarsToCents, formatMajorPrice } from "@/lib/format-money";
import {
  CountryPriceList,
  countryOverridesForApi,
  type CountryPrice,
} from "@/components/zillionaire/CountryPriceList";

type Region = {
  currency: string;
  countries: string[];
  ratePerMinuteMinor: number;
  ratePerMinute: number;
  fixed: boolean;
};

export type PricedTitle = {
  id: string;
  title: string;
  contentStatus?: string;
  pricingMode?: "free" | "per_minute";
  basePricePerMinuteUsdMinor?: number | null;
  /** Local prices set by hand, in normal money. */
  currencyPriceOverrides?: Record<string, number>;
  /** Prices set by hand for single countries, in normal money. */
  countryPriceOverrides?: Record<string, number>;
};

/**
 * Change a title's price at any time, even while it's live. The new price applies to people
 * already watching from their next billed second; viewers without enough balance are told to top up.
 */
export function TitlePriceEditor({
  title,
  token,
  onClose,
  onSaved,
}: {
  title: PricedTitle;
  token: string | null | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [mode, setMode] = useState<"free" | "per_minute">(title.pricingMode ?? "per_minute");
  const [usd, setUsd] = useState(
    title.basePricePerMinuteUsdMinor ? centsToDollarsInput(title.basePricePerMinuteUsdMinor) : "0.05",
  );
  const [overrides, setOverrides] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(title.currencyPriceOverrides ?? {}).map(([c, v]) => [c, String(v)]),
    ),
  );
  const [countryOverrides, setCountryOverrides] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(title.countryPriceOverrides ?? {}).map(([c, v]) => [
        c,
        String(Number(v.toFixed(8))),
      ]),
    ),
  );
  const [regions, setRegions] = useState<Region[]>([]);
  const [countries, setCountries] = useState<CountryPrice[]>([]);
  const [availability, setAvailability] = useState("worldwide");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // US cents with up to six decimals, e.g. "0.0005" dollars = 0.05 cents.
  const usdMinor = dollarsToCents(usd);
  const body = (preview: boolean) => ({
    action: "set_pricing",
    pricingMode: mode,
    basePricePerMinuteUsdMinor: mode === "per_minute" ? usdMinor : 0,
    currencyOverrides: Object.fromEntries(
      Object.entries(overrides)
        .filter(([, v]) => v.trim() !== "" && Number(v) > 0)
        .map(([c, v]) => [c, Number(v)]),
    ),
    countryOverrides: countryOverridesForApi(countryOverrides),
    preview,
    reason: "Price changed in Zillionaire",
  });

  const send = async (preview: boolean) => {
    const headers = await getWebAuthHeaders(token);
    const res = await fetch(`/api/public/v1/zillionaire/content-assets/${title.id}/actions`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body(preview)),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Couldn't update the price. Try again.");
    return data as { regions?: Region[]; countries?: CountryPrice[]; availability?: string };
  };

  const invalidPrice =
    mode === "per_minute" && (!Number.isFinite(usdMinor) || usdMinor <= 0 || usdMinor > 5000);

  useEffect(() => {
    if (invalidPrice) return;
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      send(true)
        .then((data) => {
          if (cancelled) return;
          setRegions(data.regions ?? []);
          setCountries(data.countries ?? []);
          setAvailability(data.availability ?? "worldwide");
          setError(null);
        })
        .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => !cancelled && setLoading(false));
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, usd, JSON.stringify(overrides), JSON.stringify(countryOverrides)]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await send(false);
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-y-auto space-y-4 rounded-xl border border-slate-700 bg-slate-900 p-6 text-xs shadow-2xl">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-base font-bold text-white">
            <BadgeDollarSign className="h-5 w-5 text-emerald-400" />
            Price: {title.title}
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-white" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="text-slate-400">
          {title.contentStatus === "published"
            ? "This title is live. The new price applies straight away, including to people watching now. Anyone without enough balance is asked to top up."
            : "The new price applies once this title is live."}
        </p>
        <div className="grid grid-cols-2 gap-2">
          {(["free", "per_minute"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`rounded-lg border px-3 py-2 font-semibold ${
                mode === m
                  ? "border-emerald-500 bg-emerald-950 text-emerald-200"
                  : "border-slate-700 bg-slate-950 text-slate-300"
              }`}
            >
              {m === "free" ? "Free to watch" : "Pay per minute"}
            </button>
          ))}
        </div>
        {mode === "per_minute" && (
          <label className="block font-semibold text-slate-300">
            Price per minute (US$)
            <input
              type="number"
              inputMode="decimal"
              min="0.00000001"
              max="50"
              step="any"
              value={usd}
              onChange={(e) => setUsd(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <span className="mt-1 block font-normal text-slate-500">
              Up to 8 decimals, e.g. 0.0005. Converted into each currency; type a currency or
              country price below to set it yourself.
            </span>
          </label>
        )}
        {mode === "per_minute" && (
          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-800">
            <div className="sticky top-0 flex items-center justify-between bg-slate-950 px-3 py-2 font-semibold text-slate-300">
              <span>
                Countries it's approved for{" "}
                <span className="font-normal text-slate-500">
                  (
                  {availability === "selected"
                    ? "selected countries"
                    : availability === "except"
                      ? "worldwide except blocked countries"
                      : "worldwide"}
                  )
                </span>
              </span>
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            </div>
            {regions.map((r) => (
              <div
                key={r.currency}
                className="flex items-center gap-2 border-t border-slate-800 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-white">{r.currency}</div>
                  <div className="truncate text-slate-500">
                    {r.countries.length ? r.countries.join(", ") : "Other countries"}
                  </div>
                </div>
                <input
                  type="number"
                  min="0"
                  step="any"
                  placeholder={String(Number(r.ratePerMinute.toFixed(8)))}
                  title={formatMajorPrice(r.ratePerMinute, r.currency)}
                  value={overrides[r.currency] ?? ""}
                  onChange={(e) => setOverrides((o) => ({ ...o, [r.currency]: e.target.value }))}
                  aria-label={`Price per minute in ${r.currency}`}
                  className="w-28 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-right text-white"
                />
                <span className="w-10 text-slate-500">/min</span>
              </div>
            ))}
          </div>
        )}
        {mode === "per_minute" && (
          <CountryPriceList
            countries={countries}
            overrides={countryOverrides}
            onChange={setCountryOverrides}
            loading={loading}
          />
        )}
        {invalidPrice && (
          <p className="text-rose-300">Enter a price between $0.00000001 and $50 per minute.</p>
        )}
        {error && <p className="text-rose-300">{error}</p>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-slate-800 px-3 py-2 font-semibold text-slate-300 hover:bg-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || invalidPrice}
            onClick={() => void save()}
            className="rounded bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save price"}
          </button>
        </div>
      </div>
    </div>
  );
}
