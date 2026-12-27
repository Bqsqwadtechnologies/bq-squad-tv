import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "type" | "min" | "max"
> & {
  /** Current number. `null` shows an empty box. */
  value: number | null;
  /** Called with the typed number whenever the box holds a valid number. */
  onValueChange: (value: number) => void;
  /** Called when the box is cleared, so callers can keep an empty state. */
  onClear?: () => void;
  min?: number;
  max?: number;
  /** Round to whole numbers when the box loses focus. */
  integer?: boolean;
  /**
   * Fill in this number when the box is left empty and loses focus. Leave
   * undefined to keep the box empty (for example a deposit amount).
   */
  fallback?: number;
};

const clamp = (n: number, min?: number, max?: number) => {
  let v = n;
  if (min !== undefined && v < min) v = min;
  if (max !== undefined && v > max) v = max;
  return v;
};

/**
 * A number box people can freely clear and retype. Plain controlled number
 * inputs that do `Math.max(min, Number(value))` refill the old number as soon
 * as the last digit is deleted, which blocks typing a new value. This keeps the
 * typed text while editing and only applies min/max/rounding on blur.
 */
export function NumberInput({
  value,
  onValueChange,
  onClear,
  min,
  max,
  integer,
  fallback,
  onBlur,
  ...rest
}: Props) {
  const [draft, setDraft] = useState(
    value === null || !Number.isFinite(value) ? "" : String(value),
  );
  const editing = useRef(false);

  useEffect(() => {
    if (editing.current) return;
    setDraft(value === null || !Number.isFinite(value) ? "" : String(value));
  }, [value]);

  return (
    <input
      {...rest}
      type="number"
      inputMode={integer ? "numeric" : "decimal"}
      min={min}
      max={max}
      value={draft}
      onFocus={(e) => {
        editing.current = true;
        rest.onFocus?.(e);
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() === "") {
          onClear?.();
          return;
        }
        const n = Number(raw);
        if (Number.isFinite(n)) onValueChange(n);
      }}
      onBlur={(e) => {
        editing.current = false;
        const raw = draft.trim();
        if (raw === "") {
          if (fallback !== undefined) {
            setDraft(String(fallback));
            onValueChange(fallback);
          }
        } else {
          const n = Number(raw);
          if (Number.isFinite(n)) {
            const fixed = clamp(integer ? Math.round(n) : n, min, max);
            if (fixed !== n) {
              setDraft(String(fixed));
              onValueChange(fixed);
            }
          }
        }
        onBlur?.(e);
      }}
    />
  );
}
