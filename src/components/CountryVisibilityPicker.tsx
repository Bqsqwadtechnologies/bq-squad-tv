import { useMemo, useState } from "react";
import { Globe } from "lucide-react";
import { ALL_COUNTRIES } from "@/lib/kyc-country-rules";

export type VisibilityMode = "GLOBAL" | "WHITELIST" | "BLACKLIST";

/** Lets an uploader choose which countries can watch a video. Works with touch, no Ctrl-click. */
export function CountryVisibilityPicker({
  mode,
  countries,
  onChange,
}: {
  mode: VisibilityMode;
  countries: string[];
  onChange: (mode: VisibilityMode, countries: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const selected = useMemo(() => new Set(countries), [countries]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = q
      ? ALL_COUNTRIES.filter((c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q)
      : ALL_COUNTRIES;
    // Selected countries first so they're easy to review.
    return [...rows].sort((a, b) => Number(selected.has(b.code)) - Number(selected.has(a.code)));
  }, [query, selected]);

  const toggle = (code: string) =>
    onChange(mode, selected.has(code) ? countries.filter((c) => c !== code) : [...countries, code]);

  return (
    <div className="space-y-3 rounded-xl border border-border bg-background p-4">
      <div className="flex items-start gap-2">
        <Globe className="mt-0.5 h-4 w-4 text-primary" />
        <div>
          <p className="text-sm font-semibold">Where can people watch this?</p>
          <p className="text-xs text-muted-foreground">
            Viewers outside these countries won't see or play it. You can ask for a change later.
          </p>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {(
          [
            ["GLOBAL", "Everywhere"],
            ["WHITELIST", "Only selected countries"],
            ["BLACKLIST", "Everywhere except…"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => onChange(value, value === "GLOBAL" ? [] : countries)}
            className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
              mode === value
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-card text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {mode !== "GLOBAL" && (
        <>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search countries"
            className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
          />
          <div className="max-h-56 overflow-y-auto rounded-lg border border-border">
            {list.map((c) => (
              <label
                key={c.code}
                className="flex cursor-pointer items-center gap-3 border-b border-border px-3 py-2 text-sm last:border-0"
              >
                <input
                  type="checkbox"
                  checked={selected.has(c.code)}
                  onChange={() => toggle(c.code)}
                  className="h-4 w-4"
                />
                <span className="flex-1">{c.name}</span>
                <span className="text-xs text-muted-foreground">{c.code}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {countries.length
              ? `${countries.length} ${countries.length === 1 ? "country" : "countries"} ${
                  mode === "WHITELIST" ? "can watch" : "blocked"
                }`
              : mode === "WHITELIST"
                ? "Pick at least one country."
                : "No countries blocked yet."}
          </p>
        </>
      )}
    </div>
  );
}
