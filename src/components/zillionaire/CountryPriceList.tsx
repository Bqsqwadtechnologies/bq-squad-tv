import { useMemo, useState } from "react";
import { formatMajorPrice } from "@/lib/format-money";

export type CountryPrice = {
  country: string;
  currency: string;
  /** Per-minute price in the currency's smallest unit (may be fractional). */
  ratePerMinuteMinor: number;
  /** Per-minute price in normal money, e.g. 0.0005 for a twentieth of a cent. */
  ratePerMinute: number;
  custom?: boolean;
};

let regionNames: Intl.DisplayNames | null = null;
function countryName(code: string): string {
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Every country with its per-minute price. Owners type a price for any country to set it
 * themselves (in the currency that country's viewers are charged in); empty keeps the
 * converted price.
 */
export function CountryPriceList({
  countries,
  overrides,
  onChange,
  loading,
  className = "",
}: {
  countries: CountryPrice[];
  overrides: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  loading?: boolean;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return countries
      .map((c) => ({ ...c, name: countryName(c.country) }))
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          c.country.toLowerCase().includes(q) ||
          c.currency.toLowerCase().includes(q),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [countries, query]);
  const customCount = Object.values(overrides).filter((v) => v.trim() !== "").length;

  return (
    <div className={`rounded-lg border border-white/10 ${className}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-white/5 px-2 py-1.5">
        <span className="text-[11px] font-semibold text-slate-200">
          Price per country ({countries.length})
          {customCount > 0 ? ` · ${customCount} set by you` : ""}
          {loading ? " · updating…" : ""}
        </span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search country or currency"
          aria-label="Search countries"
          className="ml-auto w-44 rounded border border-white/10 bg-[#030919] px-2 py-1 text-[11px] text-white"
        />
      </div>
      <div className="max-h-72 overflow-y-auto">
        <table className="w-full text-[11px]">
          <thead className="sticky top-0 bg-[#0b1226] text-slate-400">
            <tr>
              <th className="px-2 py-1 text-left">Country</th>
              <th className="px-2 py-1 text-left">Charged in</th>
              <th className="px-2 py-1 text-right">Converted / min</th>
              <th className="px-2 py-1 text-right">Your price / min</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.country} className="border-t border-white/5 text-slate-200">
                <td className="px-2 py-1">
                  {c.name} <span className="font-mono text-slate-500">{c.country}</span>
                </td>
                <td className="px-2 py-1 font-mono">{c.currency}</td>
                <td className="px-2 py-1 text-right">
                  {formatMajorPrice(c.ratePerMinute, c.currency)}
                </td>
                <td className="px-2 py-1 text-right">
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    placeholder={String(Number(c.ratePerMinute.toFixed(8)))}
                    value={overrides[c.country] ?? ""}
                    onChange={(e) => onChange({ ...overrides, [c.country]: e.target.value })}
                    aria-label={`Price per minute in ${c.name} (${c.currency})`}
                    className="w-32 rounded border border-white/10 bg-[#030919] px-2 py-0.5 text-right text-white"
                  />
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-2 py-3 text-center text-slate-500">
                  {countries.length === 0 ? "Enter a price to see every country." : "No match."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Typed country prices -> numbers for the API (empty and non-positive entries dropped). */
export function countryOverridesForApi(overrides: Record<string, string>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(overrides)
      .filter(([, v]) => v.trim() !== "" && Number(v) > 0)
      .map(([c, v]) => [c, Number(v)]),
  );
}
