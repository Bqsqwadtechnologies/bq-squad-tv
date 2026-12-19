export function formatMinorCurrency(amountMinor: number, currency = "USD"): string {
  if (!Number.isSafeInteger(amountMinor)) return "—";
  try {
    const locale = undefined;
    const digits =
      new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2;
    const scale = 10n ** BigInt(digits);
    const minor = BigInt(amountMinor);
    const whole = minor / scale;
    const fraction = (minor < 0n ? -minor : minor) % scale;
    const wholeFormatter = new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    });
    const parts = wholeFormatter.formatToParts(minor < 0n && whole === 0n ? -1n : whole);
    if (minor < 0n && whole === 0n) {
      const zero = new Intl.NumberFormat(locale, {
        useGrouping: false,
        maximumFractionDigits: 0,
      }).format(0);
      for (let index = parts.length - 1; index >= 0; index--) {
        if (parts[index]?.type === "group") parts.splice(index, 1);
        else if (parts[index]?.type === "integer") parts[index] = { ...parts[index]!, value: zero };
      }
    }
    if (digits === 0) return parts.map((part) => part.value).join("");
    const decimal =
      new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
        .formatToParts(1.1)
        .find((part) => part.type === "decimal")?.value ?? ".";
    const digitFormatter = new Intl.NumberFormat(locale, {
      useGrouping: false,
      maximumFractionDigits: 0,
    });
    const fractionText = fraction
      .toString()
      .padStart(digits, "0")
      .split("")
      .map((digit) => digitFormatter.format(Number(digit)))
      .join("");
    let lastNumeric = -1;
    parts.forEach((part, index) => {
      if (part.type === "integer" || part.type === "group") lastNumeric = index;
    });
    parts.splice(
      lastNumeric + 1,
      0,
      { type: "decimal", value: decimal },
      { type: "fraction", value: fractionText },
    );
    return parts.map((part) => part.value).join("");
  } catch {
    return currency + " " + amountMinor;
  }
}

/**
 * Formats a per-minute price given in the currency's smallest unit. Per-minute prices can be
 * fractional (e.g. 0.0125 cents), so up to eight decimals of normal money are shown when they matter.
 */
export function formatRatePerMinute(rateMinor: number, currency = "USD"): string {
  if (!Number.isFinite(rateMinor)) return "—";
  let digits = 2;
  try {
    digits =
      new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2;
  } catch {
    digits = 2;
  }
  const major = rateMinor / 10 ** digits;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: Math.min(20, Math.max(digits, 8)),
    }).format(major);
  } catch {
    return `${Number(major.toFixed(Math.max(digits, 8)))} ${currency}`;
  }
}

/** Formats an amount in normal money (e.g. 0.0005 dollars) with up to eight decimals. */
export function formatMajorPrice(amount: number, currency = "USD"): string {
  if (!Number.isFinite(amount)) return "—";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 8,
    }).format(amount);
  } catch {
    return `${Number(amount.toFixed(8))} ${currency}`;
  }
}

/** Dollars typed by an owner (up to eight decimals) -> US cents, without rounding to whole cents. */
export function dollarsToCents(value: string): number {
  const dollars = Number.parseFloat(value);
  if (!Number.isFinite(dollars)) return NaN;
  return Math.round(dollars * 100_000_000) / 1_000_000;
}

/** US cents -> a dollars string for an input, keeping every decimal. */
export function centsToDollarsInput(cents: number): string {
  return String(Number((cents / 100).toFixed(8)));
}
