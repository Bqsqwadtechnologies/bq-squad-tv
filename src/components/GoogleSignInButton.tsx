import { useEffect, useRef, useState } from "react";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential: string }) => void;
            auto_select?: boolean;
            cancel_on_tap_outside?: boolean;
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: {
              theme?: "outline" | "filled_blue" | "filled_black";
              size?: "large" | "medium" | "small";
              text?: "signin_with" | "signup_with" | "continue_with" | "signin";
              shape?: "rectangular" | "pill" | "circle" | "square";
              width?: number;
            },
          ) => void;
          prompt: () => void;
        };
      };
    };
  }
}

const BUTTON_WIDTH = 300;

// Start loading the Google client ID and the Google Identity script as soon as
// this module is imported in the browser, so the real Google button is usually
// ready before the user even reaches it. Both are cached for the whole session.
let clientIdPromise: Promise<string> | null = null;
let scriptPromise: Promise<void> | null = null;

function loadClientId(): Promise<string> {
  if (!clientIdPromise) {
    clientIdPromise = fetch("/api/public/v1/auth/web/config", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.json() as Promise<{ googleClientId?: string; googleConfigured?: boolean }>;
      })
      .then((cfg) => {
        const id = cfg.googleClientId?.trim() ?? "";
        if (!id || cfg.googleConfigured === false) throw new Error("missing");
        return id;
      })
      .catch((error) => {
        clientIdPromise = null; // allow a later retry
        throw error;
      });
  }
  return clientIdPromise;
}

function loadGoogleScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.reject(new Error("ssr"));
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      document.querySelector("script[data-google-identity='true']")?.remove();
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.dataset["googleIdentity"] = "true";
      script.onload = () => (window.google?.accounts?.id ? resolve() : reject(new Error("no-gis")));
      script.onerror = () => reject(new Error("script"));
      document.head.appendChild(script);
    }).catch((error) => {
      scriptPromise = null; // allow a later retry
      throw error;
    });
  }
  return scriptPromise;
}

if (typeof window !== "undefined") {
  void loadClientId().catch(() => {});
  void loadGoogleScript().catch(() => {});
}

function GoogleG({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

export function GoogleSignInButton({
  clientId: propClientId,
  onCredential,
  disabled = false,
  onRetry,
}: {
  clientId?: string;
  onCredential: (credential: string) => void;
  disabled?: boolean;
  onRetry?: () => void;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const onCredentialRef = useRef(onCredential);
  onCredentialRef.current = onCredential;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<null | "missing" | "network">(null);
  const [pendingClick, setPendingClick] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pendingClickRef = useRef(false);
  pendingClickRef.current = pendingClick;

  // Render the real Google button once, on top of the always-visible button.
  // It is not re-rendered when `disabled` changes, so it never flickers.
  useEffect(() => {
    let cancelled = false;
    setFailed(null);
    const idPromise = propClientId?.trim() ? Promise.resolve(propClientId.trim()) : loadClientId();
    Promise.all([idPromise, loadGoogleScript()])
      .then(([clientId]) => {
        const element = overlayRef.current;
        if (cancelled || !element || !window.google?.accounts?.id) return;
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => {
            if (response.credential) onCredentialRef.current(response.credential);
          },
          cancel_on_tap_outside: true,
        });
        element.replaceChildren();
        window.google.accounts.id.renderButton(element, {
          theme: "filled_blue",
          size: "large",
          shape: "pill",
          text: "continue_with",
          width: BUTTON_WIDTH,
        });
        setReady(true);
        // The user tapped before Google finished loading: open Google's chooser now.
        if (pendingClickRef.current) {
          setPendingClick(false);
          try {
            window.google.accounts.id.prompt();
          } catch {
            // The real button is now visible; the user can tap it.
          }
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setPendingClick(false);
        setFailed(error instanceof Error && error.message === "missing" ? "missing" : "network");
      });
    return () => {
      cancelled = true;
    };
  }, [propClientId, attempt]);

  return (
    <div className="mt-4 flex w-full flex-col items-center gap-2">
      <div
        className={`relative h-[44px] w-[300px] max-w-full ${disabled ? "pointer-events-none opacity-60" : ""}`}
      >
        {/* Always-visible button: shown instantly, never a loading message. */}
        <button
          type="button"
          disabled={disabled}
          aria-hidden={ready}
          tabIndex={ready ? -1 : 0}
          onClick={() => {
            if (failed) {
              onRetry?.();
              setAttempt((value) => value + 1);
            }
            setPendingClick(true);
          }}
          className={`absolute inset-0 flex w-full items-center rounded-full bg-[#1a73e8] pl-1 pr-4 text-sm font-medium text-white shadow-sm transition hover:bg-[#1765cc] ${ready ? "invisible" : ""}`}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white">
            <GoogleG className="h-[18px] w-[18px]" />
          </span>
          <span className="flex-1 text-center">
            {pendingClick && !failed ? "Opening Google…" : "Continue with Google"}
          </span>
        </button>
        {/* Google's own button sits exactly on top and takes over the moment it is ready. */}
        <div
          ref={overlayRef}
          className={`absolute inset-0 flex justify-center transition-opacity duration-150 ${ready ? "opacity-100" : "pointer-events-none opacity-0"}`}
        />
      </div>
      {failed && (
        <p
          className="max-w-[320px] text-center text-xs text-amber-600 dark:text-amber-200/90"
          role="status"
        >
          {failed === "missing"
            ? "Google sign-in isn't available right now. Please use email and password."
            : "Couldn't reach Google. Check your connection and tap the button again."}
        </p>
      )}
    </div>
  );
}
