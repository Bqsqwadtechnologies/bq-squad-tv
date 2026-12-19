import { useEffect, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  getActiveWebIdToken,
  getWebAccount,
  getWebAuthHeaders,
  restoreWebSession,
} from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/profile/setup")({ component: ProfileSetupPage });

function ProfileSetupPage() {
  const [ready, setReady] = useState(false);
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [needsProfile, setNeedsProfile] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (ready) return;
    const timer = window.setTimeout(() => setSlow(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [ready]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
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
        if (account.emailVerified !== true) {
          window.location.replace("/account");
          return;
        }
        setNeedsProfile(account.profileComplete !== true);
        if (account.profileComplete === true) {
          window.location.replace("/");
          return;
        }
        setReady(true);
      } catch (error) {
        if (active) {
          setMessage(
            error instanceof Error && error.name !== "AbortError"
              ? error.message
              : "This is taking longer than usual. You can still review the Terms and Privacy Policy using the links below.",
          );
          setReady(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const token = await getActiveWebIdToken();
      if (!token) throw new Error("Your sign-in session expired. Please sign in again.");
      if (needsProfile) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
          throw new Error("Enter your date of birth in YYYY-MM-DD format.");
        }
        const profileResponse = await fetch("/api/public/v1/profile/complete", {
          method: "POST",
          headers: { ...(await getWebAuthHeaders(token)), "content-type": "application/json" },
          body: JSON.stringify({ dateOfBirth, parentalPin: null }),
        });
        const profileResult = (await profileResponse.json()) as {
          profileComplete?: boolean;
          error?: string;
        };
        if (!profileResponse.ok || profileResult.profileComplete !== true) {
          throw new Error(profileResult.error ?? "Your profile could not be completed.");
        }
      }
      window.location.replace("/");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Account setup could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  if (!ready) {
    return (
      <main className="min-h-screen grid place-items-center bg-background px-4 text-foreground">
        <div className="flex flex-col items-center text-center" role="status" aria-live="polite">
          <span
            className="h-10 w-10 animate-spin rounded-full border-4 border-primary/20 border-t-primary"
            aria-hidden="true"
          />
          <p className="mt-5 font-semibold">Setting up your account…</p>
          {slow && (
            <div className="mt-5 flex gap-3">
              <a
                href="/profile/setup"
                className="rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground"
              >
                Try again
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

  return (
    <main className="min-h-screen bg-background text-foreground px-4 py-12">
      <section className="mx-auto max-w-lg rounded-2xl border border-border bg-card p-6 shadow-sm">
        <h1 className="text-2xl font-semibold">Finish setting up your account</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Your country and wallet currency are detected automatically from your connection. You do
          not need to select a country.
        </p>
        <form onSubmit={submit} className="mt-6 space-y-5">
          {needsProfile && (
            <label className="block text-sm font-medium">
              Date of birth
              <input
                type="date"
                required
                value={dateOfBirth}
                onChange={(event) => setDateOfBirth(event.target.value)}
                className="mt-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground"
              />
            </label>
          )}
          {message && (
            <p role="alert" className="text-sm text-destructive">
              {message}
            </p>
          )}
          <button
            disabled={busy || !accepted}
            className="w-full rounded-lg bg-primary px-4 py-3 font-semibold text-primary-foreground disabled:opacity-50"
          >
            {busy ? "Saving…" : "Continue to Home"}
          </button>
        </form>
      </section>
    </main>
  );
}
