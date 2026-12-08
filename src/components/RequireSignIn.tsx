import { useEffect, useState, type ReactNode } from "react";
import { restoreWebSession } from "@/lib/firebase-web-auth";

/**
 * Wraps pages that only signed-in viewers may open (Settings, Downloads).
 * Visitors without an account are sent to sign in and come back afterwards.
 */
export function RequireSignIn({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"checking" | "signed-in" | "redirecting">("checking");

  useEffect(() => {
    let active = true;
    void (async () => {
      let token: string | null = null;
      try {
        token = await restoreWebSession();
      } catch {
        token = null;
      }
      if (!active) return;
      if (token) {
        setState("signed-in");
        return;
      }
      setState("redirecting");
      const next = window.location.pathname + window.location.search;
      window.location.replace("/account?next=" + encodeURIComponent(next));
    })();
    return () => {
      active = false;
    };
  }, []);

  if (state === "signed-in") return <>{children}</>;
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-screen items-center justify-center bg-[#F8FAFC] px-6 text-center text-sm font-semibold text-slate-600"
    >
      {state === "redirecting" ? "Please sign in to continue…" : "Checking your account…"}
    </div>
  );
}
