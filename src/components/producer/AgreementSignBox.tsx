import { useState } from "react";
import { PenLine } from "lucide-react";

/** Typed-name signature with an "I agree" tick box. */
export function AgreementSignBox({
  expectedNames,
  busy,
  label,
  onSign,
}: {
  expectedNames: string[];
  busy: boolean;
  label: string;
  onSign: (typedName: string) => void;
}) {
  const [name, setName] = useState("");
  const [agree, setAgree] = useState(false);
  return (
    <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={agree}
          onChange={(e) => setAgree(e.target.checked)}
          className="mt-1"
        />
        <span>I have read this agreement and I agree to it.</span>
      </label>
      <div>
        <label className="text-xs font-medium">Type your full name to sign</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={expectedNames[0] ?? "Full legal name"}
          className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
        />
        {expectedNames.length > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Must match your verified name: {expectedNames.join(" or ")}.
          </p>
        )}
      </div>
      <button
        type="button"
        disabled={busy || !agree || name.trim().length < 2}
        onClick={() => onSign(name.trim())}
        className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-primary-foreground disabled:opacity-50"
      >
        <PenLine className="h-4 w-4" />
        {busy ? "Signing…" : label}
      </button>
    </div>
  );
}
