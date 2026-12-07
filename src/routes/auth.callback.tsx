import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { getWebAccount, getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/auth/callback")({ component: AuthCallbackPage });

function AuthCallbackPage() {
  const [message, setMessage] = useState("Completing your sign-in…");
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 12_000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        // Firebase's persisted session is the source of truth. Do not trust
        // arbitrary access tokens copied from callback query/hash parameters.
        const token = await restoreWebSession();
        if (!token) {
          window.location.replace("/account");
          return;
        }
        const account = await getWebAccount();
        if (!account) {
          window.location.replace("/account");
          return;
        }
        if (!account.emailVerified) {
          window.location.replace("/account");
          return;
        }
        if (account.profileComplete !== true) {
          window.location.replace("/profile/setup");
          return;
        }
        try {
          const legalResponse = await fetch("/api/public/v1/legal/status?audience=public", {
            headers: await getWebAuthHeaders(token),
            cache: "no-store",
          });
          if (legalResponse.ok) {
            const legal = (await legalResponse.json()) as { acceptanceRequired?: boolean };
            if (legal.acceptanceRequired) {
              window.location.replace("/account");
              return;
            }
          }
        } catch {
          // A transient legal-check error must not trap a returning verified user.
        }
        window.location.replace("/");
      } catch {
        if (active)
          setMessage(
            "We could not complete sign-in. Please return to the account page and try again.",
          );
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="min-h-screen grid place-items-center bg-background px-4 text-foreground">
      <div className="flex flex-col items-center text-center">
        <p role="status">{message}</p>
        {(slow || message !== "Completing your sign-in…") && (
          <div className="mt-5 flex gap-3">
            <a
              href="/"
              className="rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground"
            >
              Go to Home
            </a>
            <a
              href="/account"
              className="rounded-xl border border-border px-4 py-2.5 text-sm font-semibold"
            >
              Back to account
            </a>
          </div>
        )}
      </div>
    </main>
  );
}
