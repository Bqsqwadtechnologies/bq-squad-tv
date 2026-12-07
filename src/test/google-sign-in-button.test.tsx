import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// The component preloads config and the Google script at module load and caches
// them, so each test imports a fresh copy after stubbing fetch.
async function loadButton() {
  vi.resetModules();
  return (await import("@/components/GoogleSignInButton")).GoogleSignInButton;
}

function configResponse(body: object) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("Google sign-in button", () => {
  beforeEach(() => {
    delete (window as { google?: unknown }).google;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.querySelector("script[data-google-identity='true']")?.remove();
    delete (window as { google?: unknown }).google;
  });

  it("shows a Continue with Google button immediately, with no loading message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const GoogleSignInButton = await loadButton();
    render(<GoogleSignInButton onCredential={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Continue with Google/i })).toBeInTheDocument();
    expect(screen.queryByText(/Preparing|Loading Google/i)).toBeNull();
  });

  it("tells the user to use email when Google sign-in is not configured", async () => {
    vi.stubGlobal(
      "fetch",
      // A fresh response per call: the module preload and the component each read one.
      vi.fn(() => Promise.resolve(configResponse({ googleClientId: "", googleConfigured: false }))),
    );
    const GoogleSignInButton = await loadButton();
    render(<GoogleSignInButton onCredential={vi.fn()} />);
    expect(await screen.findByText(/isn't available right now/i)).toBeInTheDocument();
  });

  it("retries when the button is tapped after a network failure", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const GoogleSignInButton = await loadButton();
    render(<GoogleSignInButton onCredential={vi.fn()} />);
    expect(await screen.findByText(/Couldn't reach Google/i)).toBeInTheDocument();
    const callsBefore = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /Continue with Google/i }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it("reports a Google script load failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        configResponse({
          googleClientId: "id.apps.googleusercontent.com",
          googleConfigured: true,
        }),
      ),
    );
    const GoogleSignInButton = await loadButton();
    render(<GoogleSignInButton onCredential={vi.fn()} />);
    const script = document.querySelector<HTMLScriptElement>("script[data-google-identity='true']");
    expect(script).not.toBeNull();
    script?.dispatchEvent(new Event("error"));
    expect(await screen.findByText(/Couldn't reach Google/i)).toBeInTheDocument();
  });

  it("renders Google's real button on top once ready", async () => {
    const renderButton = vi.fn((el: HTMLElement) => {
      const child = document.createElement("iframe");
      child.setAttribute("data-testid", "google-iframe");
      el.appendChild(child);
    });
    window.google = { accounts: { id: { initialize: vi.fn(), renderButton, prompt: vi.fn() } } };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        configResponse({
          googleClientId: "id.apps.googleusercontent.com",
          googleConfigured: true,
        }),
      ),
    );
    const GoogleSignInButton = await loadButton();
    const { container } = render(<GoogleSignInButton onCredential={vi.fn()} />);
    await waitFor(() => expect(renderButton).toHaveBeenCalledTimes(1));
    expect(container.querySelector('[data-testid="google-iframe"]')).not.toBeNull();
  });
});
