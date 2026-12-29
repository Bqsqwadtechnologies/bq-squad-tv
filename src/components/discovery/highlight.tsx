import type { ReactNode } from "react";

/** Every place the typed letters appear in `text`, shown in blue (PLAN.md §7). */
export function highlightMatch(text: string, typed: string): ReactNode {
  const needle = typed.trim();
  if (!needle) return text;
  const lower = text.toLowerCase();
  const find = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  let at = lower.indexOf(find);
  while (at !== -1) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(
      <mark key={at} className="bg-transparent font-extrabold text-sky-400">
        {text.slice(at, at + find.length)}
      </mark>,
    );
    from = at + find.length;
    at = lower.indexOf(find, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts.length > 0 ? parts : text;
}
