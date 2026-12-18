import { firebaseApiKey, firebaseProjectNumber } from "./firebase-config";

declare global {
  interface Window {
    grecaptcha?: {
      enterprise: {
        ready: (callback: () => void) => void;
        execute: (siteKey: string, options: { action: string }) => Promise<string>;
      };
    };
  }
}

type WebAppCheckConfig = {
  recaptchaSiteKey?: string;
  firebaseWebAppId?: string;
};

type AppCheckExchangeResponse = {
  token?: string;
  ttl?: string;
};

let appCheckConfigPromise: Promise<{ siteKey: string | null; appId: string | null }> | null = null;
let scriptPromise: Promise<void> | null = null;
let cachedToken: string | null = null;
let cachedTokenExpiresAt = 0;

async function getAppCheckConfig(): Promise<{ siteKey: string | null; appId: string | null }> {
  if (!appCheckConfigPromise) {
    appCheckConfigPromise = fetch("/api/public/v1/auth/web/config", { cache: "no-store" })
      .then((response) => response.json() as Promise<WebAppCheckConfig>)
      .then((config) => ({
        siteKey: config.recaptchaSiteKey?.trim() || null,
        appId: config.firebaseWebAppId?.trim() || null,
      }))
      .catch(() => ({ siteKey: null, appId: null }));
  }
  return appCheckConfigPromise;
}

async function loadRecaptchaEnterprise(siteKey: string): Promise<void> {
  if (window.grecaptcha?.enterprise) return;
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>(
        "script[data-recaptcha-enterprise='true']",
      );
      if (existing) {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener(
          "error",
          () => reject(new Error("Could not load reCAPTCHA Enterprise.")),
          { once: true },
        );
        return;
      }
      const script = document.createElement("script");
      script.src = `https://www.google.com/recaptcha/enterprise.js?render=${encodeURIComponent(siteKey)}`;
      script.async = true;
      script.defer = true;
      script.dataset["recaptchaEnterprise"] = "true";
      script.addEventListener("load", () => resolve(), { once: true });
      script.addEventListener(
        "error",
        () => reject(new Error("Could not load reCAPTCHA Enterprise.")),
        { once: true },
      );
      document.head.appendChild(script);
    });
  }
  await scriptPromise;
}

let tokenInFlight: Promise<string | null> | null = null;

/** Longest wait for the browser check before giving up, so pages never spin forever. */
const APP_CHECK_TIMEOUT_MS = 15_000;

export async function getWebAppCheckToken(): Promise<string | null> {
  if (cachedToken && Date.now() < cachedTokenExpiresAt) return cachedToken;
  // Many parts of a page ask at once; share one check instead of running several.
  if (tokenInFlight) return tokenInFlight;
  tokenInFlight = Promise.race([
    fetchWebAppCheckToken(),
    new Promise<never>((_, reject) =>
      setTimeout(
        () =>
          reject(
            new Error("The security check took too long. Check your connection and try again."),
          ),
        APP_CHECK_TIMEOUT_MS,
      ),
    ),
  ]);
  try {
    return await tokenInFlight;
  } finally {
    tokenInFlight = null;
  }
}

/** Starts the browser check early (on page load) so the first request doesn't wait for it. */
export function warmWebAppCheck(): void {
  if (typeof window === "undefined") return;
  void getWebAppCheckToken().catch(() => undefined);
}

async function fetchWebAppCheckToken(): Promise<string | null> {
  const { siteKey, appId } = await getAppCheckConfig();
  if (!siteKey || !appId) return null;

  await loadRecaptchaEnterprise(siteKey);
  const recaptchaToken = await new Promise<string>((resolve, reject) => {
    if (!window.grecaptcha?.enterprise) {
      reject(new Error("reCAPTCHA Enterprise did not initialize."));
      return;
    }
    window.grecaptcha.enterprise.ready(() => {
      void window.grecaptcha?.enterprise
        .execute(siteKey, { action: "app_check" })
        .then(resolve)
        .catch(reject);
    });
  });

  const response = await fetch(
    `https://firebaseappcheck.googleapis.com/v1/projects/${firebaseProjectNumber}/apps/${appId}:exchangeRecaptchaEnterpriseToken?key=${firebaseApiKey}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recaptchaEnterpriseToken: recaptchaToken }),
    },
  );
  const result = (await response.json()) as AppCheckExchangeResponse;
  if (!response.ok || !result.token) {
    throw new Error("Firebase App Check could not verify this website.");
  }
  const ttlSeconds = Number.parseInt((result.ttl ?? "3600s").replace(/s$/, ""), 10);
  cachedToken = result.token;
  cachedTokenExpiresAt =
    Date.now() + Math.max(60, Number.isFinite(ttlSeconds) ? ttlSeconds : 3600) * 1000 - 60_000;
  return cachedToken;
}

export async function getWebAppCheckHeaders(): Promise<Record<string, string>> {
  const token = await getWebAppCheckToken();
  return token ? { "X-Firebase-AppCheck": token } : {};
}
