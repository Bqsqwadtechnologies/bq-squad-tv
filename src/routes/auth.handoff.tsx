import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { signInWithHandoffCode } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/auth/handoff")({
  component: AuthHandoffPage,
  head: () => ({
    meta: [{ title: "Opening your console | BQ SQWAD TV" }, { name: "robots", content: "noindex" }],
  }),
});

/**
 * Landing page for links the Android app opens. The app passes a one-time code in the
 * address fragment (never sent to the server in logs); we swap it for a website session and
 * continue to the console the person tapped.
 */
function AuthHandoffPage() {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const code = new URLSearchParams(window.location.hash.slice(1)).get("code") ?? "";
    // Remove the code from the address bar and history straight away.
    window.history.replaceState(null, "", "/auth/handoff");
    if (!code) {
      window.location.replace("/account");
      return;
    }
    void signInWithHandoffCode(code)
      .then((next) => window.location.replace(next))
      .catch((failure: unknown) =>
        setError(failure instanceof Error ? failure.message : "Please sign in to continue."),
      );
  }, []);

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
      {error ? (
        <>
          <h1 className="text-xl font-bold">We couldn't sign you in automatically</h1>
          <p className="text-sm text-muted-foreground">{error}</p>
          <a
            href="/account?next=%2Fproducer"
            className="rounded-lg bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground"
          >
            Sign in
          </a>
        </>
      ) : (
        <>
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">Opening your console…</p>
        </>
      )}
    </main>
  );
}
