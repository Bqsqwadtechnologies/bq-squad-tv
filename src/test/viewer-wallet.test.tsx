import { describe, expect, it, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { Route } from "@/routes/wallet";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (config: any) => config.component,
}));
vi.mock("@/components/BrandLogo", () => ({ BrandLogo: () => <div>BQ SQWAD TV</div> }));
vi.mock("@/lib/firebase-web-auth", () => ({
  getActiveWebIdToken: vi.fn().mockResolvedValue("id-token"),
  getWebAccount: vi.fn().mockResolvedValue({ email: "viewer@example.com", emailVerified: true }),
  getWebAuthHeaders: vi.fn().mockResolvedValue({ Authorization: "Bearer id-token" }),
  restoreWebSession: vi.fn().mockResolvedValue("id-token"),
}));

const wallet = {
  balanceMinor: 0,
  currency: "NGN",
  dailySpendLimitMinor: 500000,
  spentTodayMinor: 12500,
};
const ledger = {
  items: [
    {
      id: "txn-1",
      description: "Viewing charge",
      amountMinor: -500,
      createdAt: "2026-11-20T07:00:00.000Z",
      kind: "usage",
      currency: "NGN",
    },
  ],
};
const topups = [
  { packageId: "starter", amountMinor: 100000, creditMinor: 100000, currency: "NGN" },
];

function mockFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/wallet")) return new Response(JSON.stringify(wallet), { status: 200 });
      if (url.includes("/wallet/ledger"))
        return new Response(JSON.stringify(ledger), { status: 200 });
      if (url.endsWith("/wallet/topups"))
        return new Response(JSON.stringify(topups), { status: 200 });
      return new Response("{}", { status: 200 });
    }),
  );
}

describe("Viewer wallet (V5-05 Batch 7)", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    mockFetch();
  });

  it("shows real wallet packages, transactions, usage and a low-balance action", async () => {
    const Wallet = Route as any;
    render(<Wallet />);
    await waitFor(() => expect(screen.getByText("Your balance is empty")).toBeInTheDocument());
    expect(screen.getByRole("link", { name: "View top-up options" })).toHaveAttribute(
      "href",
      "#topups",
    );
    expect(screen.getByText("Today’s usage")).toBeInTheDocument();
    expect(screen.getByText("Recent transactions")).toBeInTheDocument();
    expect(screen.getByText("Viewing charge")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pay" })).toBeInTheDocument();
  });
});

describe("Viewer wallet currency fallback", () => {
  it("shows the verified-app-store fallback only after Paystack refuses the currency", async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/wallet"))
          return new Response(JSON.stringify({ ...wallet, currency: "EUR" }), { status: 200 });
        if (url.includes("/wallet/ledger"))
          return new Response(JSON.stringify(ledger), { status: 200 });
        if (url.endsWith("/wallet/topups")) return new Response("[]", { status: 200 });
        if (url.endsWith("/paystack/initialize"))
          return new Response(
            JSON.stringify({ code: "PAYSTACK_CURRENCY_UNSUPPORTED", message: "no" }),
            { status: 400 },
          );
        return new Response("{}", { status: 200 });
      }),
    );
    const { fireEvent } = await import("@testing-library/react");
    const Wallet = Route as any;
    render(<Wallet />);
    const input = await screen.findByLabelText("Top-up amount in EUR");
    expect(screen.queryByText("Get it on Google Play")).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Pay" }));
    await waitFor(() => expect(screen.getByText("Get it on Google Play")).toBeInTheDocument());
  });
});
