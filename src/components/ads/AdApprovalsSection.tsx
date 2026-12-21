import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, Megaphone } from "lucide-react";
import { AdAccountsPanel } from "@/components/ads/AdAccountsPanel";
import { CampaignCards } from "@/components/ads/SelfServeCampaignReview";
import type { Campaign } from "@/components/ads/campaign-ui";
import { getActiveWebIdToken, getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";

/**
 * BQ SQWAD Ads on the Zillionaire Approvals page: ads accounts waiting to be approved and ads
 * waiting for review, in the same place every other approval happens. An advertiser can only
 * create ads after their ads account is approved here, and every ad is approved here too.
 */
export function AdApprovalsSection() {
  const [view, setView] = useState<"accounts" | "ads">("accounts");
  const [pending, setPending] = useState<Campaign[] | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const loadAds = useCallback(async () => {
    try {
      let token = await getActiveWebIdToken();
      if (!token) token = await restoreWebSession();
      const response = await fetch("/api/public/v1/zillionaire/ads/self-serve", {
        cache: "no-store",
        headers: await getWebAuthHeaders(token),
      });
      const body = (await response.json().catch(() => ({}))) as {
        campaigns?: Campaign[];
        error?: { message?: string };
      };
      if (!response.ok) throw new Error(body.error?.message ?? "Could not load ads.");
      setPending((body.campaigns ?? []).filter((c) => c.status === "PENDING_REVIEW"));
    } catch (error) {
      setPending([]);
      setNotice({ kind: "error", text: (error as Error).message });
    }
  }, []);
  useEffect(() => {
    void loadAds();
  }, [loadAds]);

  const onError = useCallback((text: string) => setNotice({ kind: "error", text }), []);

  return (
    <section className="rounded-2xl border border-border bg-card p-4 text-card-foreground shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-black">
            <Megaphone className="h-4 w-4 text-primary" /> BQ SQWAD Ads approvals
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Approve the ads account first. Only approved accounts can create ads, and every ad is
            approved here before it shows.
          </p>
        </div>
        <div className="inline-flex rounded-xl border border-border bg-background p-1">
          {(
            [
              ["accounts", "Ads accounts", BadgeCheck],
              [
                "ads",
                `Ads waiting${pending && pending.length ? ` (${pending.length})` : ""}`,
                Megaphone,
              ],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-bold ${view === id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>
      {notice && (
        <p
          role="status"
          className={`mt-3 rounded-xl border p-3 text-sm ${notice.kind === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-red-300 bg-red-50 text-red-700"}`}
        >
          {notice.text}
        </p>
      )}
      <div className="mt-4">
        {view === "accounts" ? (
          <AdAccountsPanel onDone={(text) => setNotice({ kind: "ok", text })} onError={onError} />
        ) : pending === null ? (
          <p className="text-sm text-muted-foreground">Loading ads…</p>
        ) : (
          <CampaignCards
            campaigns={pending}
            empty="No ads are waiting for approval."
            onDone={async (text) => {
              setNotice({ kind: "ok", text });
              await loadAds();
            }}
            onError={onError}
          />
        )}
      </div>
    </section>
  );
}
