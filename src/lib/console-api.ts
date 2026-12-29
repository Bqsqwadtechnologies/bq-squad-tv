import { useCallback, useEffect, useState } from "react";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";

/** Loads a signed-in Zillionaire API and posts actions to it. */
export function useConsoleApi<T>(token: string, url: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getWebAuthHeaders(token);
      const res = await fetch(url, { headers, cache: "no-store" });
      const body = (await res.json()) as T & { message?: string };
      if (!res.ok) throw new Error(body.message || "Could not load this page.");
      setData(body);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load this page.");
    } finally {
      setLoading(false);
    }
  }, [token, url]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const post = useCallback(
    async <R = Record<string, unknown>>(payload: Record<string, unknown>): Promise<R> => {
      const headers = await getWebAuthHeaders(token);
      const res = await fetch(url, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as R & { message?: string };
      if (!res.ok) throw new Error(body.message || "That did not work. Please try again.");
      return body;
    },
    [token, url],
  );

  return { data, loading, error, reload, post };
}

export const inputClass =
  "w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white";

/** ISO date ⇄ the value a datetime-local input expects (local time). */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
