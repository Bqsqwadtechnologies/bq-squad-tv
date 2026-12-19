import { useEffect, useRef, useState } from "react";
import { FileText, ShieldCheck, X } from "lucide-react";
import { getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

/**
 * Updated-terms gate.
 *
 * When the server answers any website API call with LEGAL_ACCEPTANCE_REQUIRED (for example
 * pressing play after the Terms were updated), the viewer is shown "Tap here to read the terms
 * and conditions". They read each updated document and tap "I accept" or "I reject":
 * - accept: the acceptance is saved and the original action (e.g. starting the video) is
 *   retried automatically, so the video starts playing straight away;
 * - reject: the window closes and the action stays blocked.
 *
 * Works for every audience (viewer, producer, provider) and for every legal document that the
 * platform marks as needing acceptance.
 */

type Audience = "public" | "producer" | "provider";
type LegalDoc = { slug: string; title: string; version: number; body: string; accepted: boolean };

const EVENT = "bq:legal-acceptance-request";
type GateRequest = { audience: Audience; resolve: (accepted: boolean) => void };

let pending: Promise<boolean> | null = null;

/** Opens the terms window and resolves true when the person accepts, false when they reject. */
export function requestLegalAcceptance(audience: Audience = "public"): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (pending) return pending;
  pending = new Promise<boolean>((resolve) => {
    window.dispatchEvent(
      new CustomEvent<GateRequest>(EVENT, {
        detail: {
          audience,
          resolve: (accepted) => {
            pending = null;
            resolve(accepted);
          },
        },
      }),
    );
  });
  return pending;
}

function isApiUrl(input: RequestInfo | URL): boolean {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, window.location.origin);
    return (
      url.origin === window.location.origin &&
      url.pathname.startsWith("/api/") &&
      !url.pathname.startsWith("/api/public/v1/legal/")
    );
  } catch {
    return false;
  }
}

let fetchPatched = false;
function installFetchInterceptor() {
  if (fetchPatched || typeof window === "undefined") return;
  fetchPatched = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isApiUrl(input)) return original(input, init);
    // Keep a copy so the exact same request can be sent again after the terms are accepted.
    const retryCopy = input instanceof Request ? input.clone() : null;
    const response = await original(input, init);
    if (response.status !== 403) return response;
    let code = "";
    let audience: Audience = "public";
    try {
      const data = (await response.clone().json()) as { code?: string; audience?: string };
      code = String(data.code ?? "");
      if (data.audience === "producer" || data.audience === "provider") audience = data.audience;
    } catch {
      return response;
    }
    if (code !== "LEGAL_ACCEPTANCE_REQUIRED") return response;
    const accepted = await requestLegalAcceptance(audience);
    if (!accepted) return response;
    return original(retryCopy ?? input, init);
  };
}

function renderLine(line: string, key: number) {
  const text = line.replace(/\r/g, "");
  if (!text.trim()) return <div key={key} className="h-2" />;
  const heading = /^(#{1,3})\s+(.+)$/.exec(text);
  if (heading)
    return (
      <h3 key={key} className="mb-2 mt-5 text-base font-bold text-foreground">
        {heading[2]}
      </h3>
    );
  if (text.startsWith("- "))
    return (
      <li key={key} className="ml-5 list-disc text-sm leading-6 text-foreground/85">
        {text.slice(2)}
      </li>
    );
  return (
    <p key={key} className="text-sm leading-6 text-foreground/85">
      {text.replace(/\*\*/g, "")}
    </p>
  );
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await restoreWebSession();
  return (await getWebAuthHeaders(token)) as Record<string, string>;
}

export function LegalAcceptanceGateHost() {
  const [request, setRequest] = useState<GateRequest | null>(null);
  const [docs, setDocs] = useState<LegalDoc[]>([]);
  const [reading, setReading] = useState<string | null>(null);
  const [acceptedNow, setAcceptedNow] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const readerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    installFetchInterceptor();
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<GateRequest>).detail;
      if (detail) setRequest(detail);
    };
    window.addEventListener(EVENT, onRequest);
    return () => window.removeEventListener(EVENT, onRequest);
  }, []);

  useEffect(() => {
    if (!request) return;
    let active = true;
    setLoading(true);
    setError("");
    setReading(null);
    setAcceptedNow({});
    void (async () => {
      try {
        const response = await fetch(
          "/api/public/v1/legal/status?audience=" + encodeURIComponent(request.audience),
          { headers: await authHeaders(), cache: "no-store" },
        );
        const data = (await response.json().catch(() => ({}))) as {
          pages?: LegalDoc[];
          error?: string;
        };
        if (!response.ok) throw new Error(data.error ?? "The terms could not be loaded.");
        if (active) setDocs(data.pages ?? []);
      } catch (caught) {
        if (active)
          setError(caught instanceof Error ? caught.message : "The terms could not be loaded.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [request]);

  useEffect(() => {
    readerRef.current?.scrollTo({ top: 0 });
  }, [reading]);

  if (!request) return null;

  const outstanding = docs.filter((doc) => !doc.accepted);
  const toRead = outstanding.length ? outstanding : docs;
  const current = docs.find((doc) => doc.slug === reading) ?? null;

  function close(accepted: boolean) {
    const active = request;
    setRequest(null);
    setDocs([]);
    setReading(null);
    active?.resolve(accepted);
  }

  async function saveAcceptance() {
    if (!request) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/public/v1/legal/acceptance", {
        method: "POST",
        headers: { ...(await authHeaders()), "content-type": "application/json" },
        body: JSON.stringify({
          audience: request.audience,
          acceptedSlugs: docs.map((doc) => doc.slug),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Your acceptance could not be saved.");
      close(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Your acceptance could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  function acceptCurrent() {
    if (!current) return;
    const next = { ...acceptedNow, [current.slug]: true };
    setAcceptedNow(next);
    const remaining = toRead.find((doc) => !next[doc.slug]);
    if (remaining) {
      setReading(remaining.slug);
      return;
    }
    void saveAcceptance();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-gate-title"
      className="fixed inset-0 z-[1000] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-border bg-card text-foreground shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <h2 id="legal-gate-title" className="text-base font-bold">
              {current ? current.title : "Updated terms and conditions"}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={() => close(false)}
            className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {current ? (
          <>
            <div ref={readerRef} className="flex-1 overflow-y-auto px-5 py-4">
              <p className="mb-3 text-xs text-muted-foreground">Version {current.version}</p>
              <article className="space-y-1">{current.body.split("\n").map(renderLine)}</article>
            </div>
            {error && <p className="px-5 pb-2 text-sm text-destructive">{error}</p>}
            <div className="flex flex-col-reverse gap-2 border-t border-border px-5 py-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => close(false)}
                disabled={saving}
                className="rounded-xl border border-border px-5 py-3 text-sm font-bold hover:bg-muted disabled:opacity-50"
              >
                I reject
              </button>
              <button
                type="button"
                onClick={acceptCurrent}
                disabled={saving}
                className="rounded-xl bg-primary px-5 py-3 text-sm font-bold text-primary-foreground hover:brightness-110 disabled:opacity-50"
              >
                {saving ? "Saving…" : "I accept"}
              </button>
            </div>
          </>
        ) : (
          <div className="overflow-y-auto px-5 py-5">
            <p className="text-sm leading-6 text-muted-foreground">
              Our legal documents have been updated. You need to read and accept them before you
              can continue. If you reject them, this feature will not work for you.
            </p>
            {loading ? (
              <div className="mt-6 flex justify-center">
                <div className="h-7 w-7 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            ) : (
              <ul className="mt-5 space-y-3">
                {toRead.map((doc) => (
                  <li key={doc.slug}>
                    <button
                      type="button"
                      onClick={() => setReading(doc.slug)}
                      className="flex w-full items-center gap-3 rounded-xl border border-border bg-background px-4 py-3 text-left hover:border-primary"
                    >
                      <FileText className="h-5 w-5 shrink-0 text-primary" />
                      <span className="text-sm">
                        <span className="font-bold text-primary underline">
                          Tap here to read the {doc.title}
                        </span>
                        {acceptedNow[doc.slug] ? (
                          <span className="ml-2 text-xs text-emerald-500">Accepted</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {error && <p className="mt-4 text-sm text-destructive">{error}</p>}
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => close(false)}
                className="rounded-xl border border-border px-5 py-3 text-sm font-bold hover:bg-muted"
              >
                Not now
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
