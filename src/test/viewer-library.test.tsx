import { describe, expect, it, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Route } from "@/routes/library";

vi.mock("@/components/RequireSignIn", () => ({
  RequireSignIn: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (config: any) => config.component,
  Link: ({ children, to, ...props }: any) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouterState: () => ({ location: { pathname: "/library" } }),
}));

vi.mock("@/components/ProfileAccountHub", () => ({
  ProfileAccountHub: () => <div data-testid="profile-hub">Account Hub</div>,
}));

vi.mock("@/components/ViewerBottomNav", () => ({
  ViewerBottomNav: ({ activeTab }: any) => <nav data-testid="bottom-nav">Active: {activeTab}</nav>,
}));

vi.mock("@/components/BrandLogo", () => ({
  BrandLogo: () => <div data-testid="brand-logo">BQ SQWAD TV</div>,
}));

const sync = vi.hoisted(() => ({
  fetchWatchlist: vi.fn(),
  fetchContinueWatching: vi.fn(),
  removeFromWatchlist: vi.fn(),
}));
vi.mock("@/lib/viewer-sync-client", () => sync);

describe("Viewer Library Screen synced with the account", () => {
  beforeEach(() => {
    localStorage.clear();
    sync.fetchWatchlist.mockResolvedValue([
      {
        titleId: "t_saved",
        titleName: "Saved On Phone",
        posterUrl: "https://cdn.example.com/a.jpg",
        addedAt: "2027-01-01T10:00:00Z",
      },
    ]);
    sync.fetchContinueWatching.mockResolvedValue([
      {
        titleId: "t_started",
        title: "Started On App",
        posterUrl: "",
        positionSeconds: 600,
        durationSeconds: 1200,
        progressPercent: 50,
        updatedAt: "2027-01-01T11:00:00Z",
      },
    ]);
    sync.removeFromWatchlist.mockResolvedValue(true);
  });

  it("shows tabs and the account's My List, with no sample titles", async () => {
    const Library = Route as any;
    render(<Library />);

    expect(screen.getByText("My Entertainment Library")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Watchlist/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Continue Watching/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /My Purchases/i })).toBeInTheDocument();
    expect(screen.getByText(/Downloads \(Offline Viewer\)/i)).toBeInTheDocument();

    expect(await screen.findByText("Saved On Phone")).toBeInTheDocument();
    expect(screen.queryByText("Started On App")).not.toBeInTheDocument();
    expect(screen.queryByText("Lagos Nights: Shadows of Victoria Island")).not.toBeInTheDocument();
  });

  it("shows titles started on another device under Continue Watching", async () => {
    const Library = Route as any;
    render(<Library />);
    await screen.findByText("Saved On Phone");

    fireEvent.click(screen.getByRole("button", { name: /Continue Watching/i }));
    expect(screen.getByText("Started On App")).toBeInTheDocument();
    expect(screen.getByText("50% watched")).toBeInTheDocument();
  });

  it("drops old sample titles saved on this device", async () => {
    localStorage.setItem(
      "bq_viewer_library",
      JSON.stringify([
        {
          id: "mov_lagos_nights",
          title: "Lagos Nights: Shadows of Victoria Island",
          type: "movie",
          genre: "Drama",
          posterUrl: "/brand/og-image.png",
          addedAt: "2026-11-20",
        },
      ]),
    );
    const Library = Route as any;
    render(<Library />);
    await screen.findByText("Saved On Phone");
    expect(screen.queryByText("Lagos Nights: Shadows of Victoria Island")).not.toBeInTheDocument();
  });

  it("removes a title from My List on the account", async () => {
    const Library = Route as any;
    render(<Library />);

    fireEvent.click(await screen.findByLabelText("Remove Saved On Phone"));

    expect(screen.queryByText("Saved On Phone")).not.toBeInTheDocument();
    await waitFor(() => expect(sync.removeFromWatchlist).toHaveBeenCalledWith("t_saved"));
  });
});
