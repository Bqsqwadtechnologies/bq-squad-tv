import { describe, expect, it, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";

const restore = vi.fn();
vi.mock("@/lib/firebase-web-auth", () => ({ restoreWebSession: () => restore() }));

import { RequireSignIn } from "@/components/RequireSignIn";

describe("RequireSignIn", () => {
  const replace = vi.fn();
  beforeEach(() => {
    replace.mockReset();
    restore.mockReset();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/settings", search: "", replace },
    });
  });

  it("sends visitors without an account to sign in and back", async () => {
    restore.mockResolvedValue(null);
    render(
      <RequireSignIn>
        <p>Private settings</p>
      </RequireSignIn>,
    );
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/account?next=%2Fsettings"));
    expect(screen.queryByText("Private settings")).not.toBeInTheDocument();
  });

  it("shows the page to signed-in viewers", async () => {
    restore.mockResolvedValue("token");
    render(
      <RequireSignIn>
        <p>Private settings</p>
      </RequireSignIn>,
    );
    expect(await screen.findByText("Private settings")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });
});
