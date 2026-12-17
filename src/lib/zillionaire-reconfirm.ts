/**
 * Zillionaire actions that need a fresh identity check ask for the owner access password
 * right where the owner is, instead of making them sign out of their account and back in.
 * Unlocking again with the password (and authenticator code when MFA is on) refreshes the
 * owner session, then the original request is retried once.
 */
const RECONFIRM_CODE = "OWNER_PASSWORD_RECONFIRM_REQUIRED";

let pendingPrompt: Promise<void> | null = null;

function authHeadersFrom(init: RequestInit | undefined): Record<string, string> {
  const source = new Headers(init?.headers);
  const out: Record<string, string> = {};
  source.forEach((value, key) => {
    if (key.toLowerCase() !== "content-type") out[key] = value;
  });
  return out;
}

async function needsReconfirm(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  try {
    const data = (await response.clone().json()) as { code?: string };
    return data?.code === RECONFIRM_CODE;
  } catch {
    return false;
  }
}

async function isMfaEnabled(headers: Record<string, string>): Promise<boolean> {
  try {
    const res = await fetch("/api/public/v1/zillionaire/access/status", {
      headers,
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { mfaEnabled?: boolean };
    return data.mfaEnabled === true;
  } catch {
    return false;
  }
}

function promptOwnerPassword(headers: Record<string, string>): Promise<void> {
  if (pendingPrompt) return pendingPrompt;
  pendingPrompt = (async () => {
    const mfaEnabled = await isMfaEnabled(headers);
    await new Promise<void>((resolve, reject) => {
      const overlay = document.createElement("div");
      overlay.className =
        "fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.innerHTML = `
        <form class="w-full max-w-sm space-y-4 rounded-2xl border border-white/10 bg-[#0a1435] p-6 text-white shadow-2xl font-sans">
          <div>
            <h3 class="text-base font-bold">Confirm it's you</h3>
            <p class="mt-1 text-xs text-blue-200/70">Enter your Zillionaire access password to continue. You stay signed in.</p>
          </div>
          <div data-error class="hidden rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300"></div>
          <input data-password type="password" required autocomplete="current-password" placeholder="Access password"
            class="w-full rounded-xl border border-white/10 bg-white/5 p-2.5 text-sm text-white placeholder-blue-200/40 focus:border-cyan-400 focus:outline-none" />
          ${
            mfaEnabled
              ? `<input data-code type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required placeholder="6-digit authenticator code"
            class="w-full rounded-xl border border-white/10 bg-white/5 p-2.5 text-center font-mono text-sm tracking-widest text-white placeholder-blue-200/40 focus:border-cyan-400 focus:outline-none" />`
              : ""
          }
          <div class="flex justify-end gap-2">
            <button type="button" data-cancel class="rounded-xl border border-white/10 px-4 py-2 text-xs font-semibold text-blue-200/80 hover:bg-white/5">Cancel</button>
            <button type="submit" data-submit class="rounded-xl bg-cyan-500 px-4 py-2 text-xs font-semibold text-black hover:bg-cyan-400 disabled:opacity-50">Confirm</button>
          </div>
        </form>`;
      document.body.appendChild(overlay);
      const form = overlay.querySelector("form") as HTMLFormElement;
      const password = overlay.querySelector("[data-password]") as HTMLInputElement;
      const code = overlay.querySelector("[data-code]") as HTMLInputElement | null;
      const errorBox = overlay.querySelector("[data-error]") as HTMLDivElement;
      const submit = overlay.querySelector("[data-submit]") as HTMLButtonElement;
      const close = () => overlay.remove();
      const cancel = () => {
        close();
        reject(new Error("Confirmation was cancelled. Enter your access password to continue."));
      };
      (overlay.querySelector("[data-cancel]") as HTMLButtonElement).onclick = cancel;
      overlay.onkeydown = (event) => {
        if (event.key === "Escape") cancel();
      };
      password.focus();
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (!password.value) return;
        submit.disabled = true;
        submit.textContent = "Checking…";
        errorBox.classList.add("hidden");
        try {
          const res = await fetch("/api/public/v1/zillionaire/access/unlock", {
            method: "POST",
            credentials: "same-origin",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({
              password: password.value.trim(),
              ...(code && code.value.trim() ? { code: code.value.trim() } : {}),
            }),
          });
          const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
          if (res.ok && data.ok) {
            close();
            resolve();
            return;
          }
          throw new Error(data.error || "Incorrect access password.");
        } catch (error) {
          errorBox.textContent =
            (error instanceof Error && error.message) || "Incorrect access password.";
          errorBox.classList.remove("hidden");
          submit.disabled = false;
          submit.textContent = "Confirm";
        }
      };
    });
  })().finally(() => {
    pendingPrompt = null;
  });
  return pendingPrompt;
}

/** fetch() for Zillionaire actions: asks for the access password once if needed, then retries. */
export async function zillionaireFetch(input: string, init?: RequestInit): Promise<Response> {
  const first = await fetch(input, { credentials: "same-origin", ...init });
  if (typeof document === "undefined" || !(await needsReconfirm(first))) return first;
  await promptOwnerPassword(authHeadersFrom(init));
  return fetch(input, { credentials: "same-origin", ...init });
}
