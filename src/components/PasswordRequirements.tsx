import { passwordRuleResults } from "@/lib/password-rules";

export function PasswordRequirements({ password, id }: { password: string; id?: string }) {
  const results = passwordRuleResults(password);
  return (
    <ul id={id} aria-live="polite" className="mt-2 grid gap-1 text-xs font-medium sm:grid-cols-2">
      {results.map((rule) => (
        <li
          key={rule.id}
          className={
            rule.met
              ? "flex items-center gap-1.5 text-emerald-600 dark:text-emerald-300"
              : "flex items-center gap-1.5 text-slate-500 dark:text-blue-100/60"
          }
        >
          <span aria-hidden="true">{rule.met ? "✓" : "○"}</span>
          <span>
            {rule.label}
            <span className="sr-only">{rule.met ? " (done)" : " (not yet)"}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
