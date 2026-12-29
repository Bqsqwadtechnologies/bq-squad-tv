import { useEffect, useState, useMemo, useCallback } from "react";
import { describeSchedule } from "@/lib/title-schedule";
import { createFileRoute } from "@tanstack/react-router";
import {
  Inbox,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  UserCheck,
  Tv,
  CreditCard,
  Radio,
  ShieldAlert,
  Megaphone,
  FileText,
  Search,
  Filter,
  Download,
  RefreshCw,
  ExternalLink,
  ChevronRight,
  UserPlus,
  Play,
  Film,
  Layers,
  Image as ImageIcon,
  Edit3,
  ShieldCheck,
  Database,
} from "lucide-react";
import { ConsolePageGuard, type ConsoleAccount } from "@/components/ConsolePageGuard";
import { AdApprovalsSection } from "@/components/ads/AdApprovalsSection";
import {
  CountryPriceList,
  countryOverridesForApi,
  type CountryPrice,
} from "@/components/zillionaire/CountryPriceList";
import { centsToDollarsInput, dollarsToCents } from "@/lib/format-money";
import {
  ConsoleShell,
  ConsoleWelcomeBanner,
  ConsoleKpiCard,
  ConsoleCard,
  ConsoleStatusBadge,
} from "@/components/ConsoleShell";

/** Plain-language summary of where approved titles stand after an approval. */
function approvalLiveSummary(
  results: Array<{ success: boolean; liveState?: "live" | "processing" | "no_source" }>,
): string {
  const states = results.filter((r) => r.success).map((r) => r.liveState);
  const live = states.filter((s) => s === "live").length;
  const processing = states.filter((s) => s === "processing").length;
  const missing = states.filter((s) => s === "no_source").length;
  const parts: string[] = [];
  if (live) parts.push(live === 1 ? "It is live for viewers now." : `${live} titles are live now.`);
  if (processing)
    parts.push(
      processing === 1
        ? "The video is still being prepared for streaming. It appears on Home, Movies and Search by itself as soon as that finishes. Track it in File Box."
        : `${processing} videos are still being prepared for streaming and appear for viewers by themselves when ready.`,
    );
  if (missing)
    parts.push(
      missing === 1
        ? "No uploaded video file was found for this title, so viewers can't watch it until a file is uploaded."
        : `${missing} titles have no uploaded video file yet.`,
    );
  return parts.join(" ");
}

export const Route = createFileRoute("/zillionaire/approvals")({
  component: ApprovalsRoute,
  head: () => ({
    meta: [
      { title: "Approvals Inbox | Zillionaire Control Centre" },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

function ApprovalsRoute() {
  return (
    <ConsolePageGuard role="zillionaire">
      {({ token, account, onLock }) => (
        <ConsoleShell
          consoleType="zillionaire"
          title="Approvals Inbox"
          tagline="Unified decision queue for video, episode, live stream, artwork, channel, provider, payout, and moderation reviews"
          activePath="/zillionaire/approvals"
          account={{
            email: account.email || undefined,
            isOwner: account.isOwner,
            modules: account.modules,
          }}
          onLock={onLock}
        >
          <ApprovalsInboxBody token={token} account={account} />
        </ConsoleShell>
      )}
    </ConsolePageGuard>
  );
}

export type ApprovalType =
  | "video"
  | "episode"
  | "channel"
  | "live_stream"
  | "artwork"
  | "ad_creative"
  | "producer"
  | "provider"
  | "payout"
  | "content_report"
  | "legal_issue"
  | "change_request";

/** Must match TITLE_CATEGORIES on the server (src/lib/server/published-titles.ts). */
const TITLE_CATEGORY_OPTIONS = [
  "Movies",
  "Series",
  "Kids",
  "Documentary",
  "Music",
  "Comedy",
  "Sports",
  "News",
  "Faith",
  "Entertainment",
];

/** Videos and episodes go live on approval, so they need a category. */
function needsCategory(
  activeItem: { id: string; itemType: string },
  selectedIds: Set<string>,
): boolean {
  if (activeItem.id !== "bulk") {
    return activeItem.itemType === "video" || activeItem.itemType === "episode";
  }
  return Array.from(selectedIds).some((id) => /^(video|episode):/.test(id));
}

export type ApprovalItem = {
  id: string;
  itemType: ApprovalType;
  rawId: string;
  title: string;
  submitterUid: string;
  submitterName: string;
  submitterEmail?: string;
  submittedAt: string;
  slaDeadline: string;
  slaHours: number;
  isOverdue: boolean;
  status: "pending" | "approved" | "rejected" | "changes_requested";
  assignedTo: string | null;
  priority: "urgent" | "high" | "medium" | "normal";
  details: Record<string, unknown>;
};

export type ApprovalsResponse = {
  items: ApprovalItem[];
  counts: {
    total: number;
    pending: number;
    changes_requested: number;
    approved: number;
    rejected: number;
    overdue: number;
    urgent: number;
  };
};

function formatSla(slaDeadline: string): { label: string; urgent: boolean; overdue: boolean } {
  const diffMs = new Date(slaDeadline).getTime() - Date.now();
  if (diffMs <= 0) {
    const overdueHrs = Math.abs(Math.round(diffMs / 3600000));
    return { label: `${overdueHrs}h overdue`, urgent: true, overdue: true };
  }
  const diffHrs = Math.round(diffMs / 3600000);
  if (diffHrs < 4) {
    return { label: `${diffHrs}h remaining`, urgent: true, overdue: false };
  }
  return { label: `${diffHrs}h SLA`, urgent: false, overdue: false };
}

function exportCsv(items: ApprovalItem[]) {
  if (items.length === 0) return;
  const headers = [
    "ID",
    "Type",
    "Title",
    "Submitter",
    "Status",
    "Submitted At",
    "SLA Deadline",
    "Overdue",
  ];
  const rows = items.map((i) => [
    i.id,
    i.itemType,
    `"${i.title.replace(/"/g, '""')}"`,
    `"${i.submitterName.replace(/"/g, '""')}"`,
    i.status,
    i.submittedAt,
    i.slaDeadline,
    i.isOverdue ? "YES" : "NO",
  ]);
  const csvContent = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `bq-squad-approvals-${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

const REJECTION_REASONS = [
  { code: "copyright_suspected", label: "Suspected Copyright Infringement" },
  { code: "duplicate", label: "Duplicate of Existing Catalog Video" },
  { code: "wrong_age_rating", label: "Inaccurate Age Rating / Missing Content Warnings" },
  { code: "poor_quality", label: "Audio/Video Quality Below Standard" },
  { code: "missing_proof", label: "Missing or Inadequate Proof of Rights" },
  { code: "policy_violation", label: "Platform Terms or Community Policy Violation" },
  { code: "other", label: "Other Rationale (Specify in notes)" },
];

function ApprovalsInboxBody({ token, account }: { token: string; account: ConsoleAccount }) {
  const canReview =
    account.isOwner ||
    account.modules?.includes("content") ||
    account.modules?.includes("moderation");

  const [data, setData] = useState<ApprovalsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  // Links such as /zillionaire/approvals?type=video (from Where is everything) open that tab.
  const [typeFilter, setTypeFilter] = useState<string>("all");
  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get("type");
    if (fromLink) setTypeFilter(fromLink);
  }, []);
  const [statusFilter, setStatusFilter] = useState<string>("pending");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Modal / Action state
  const [activeItem, setActiveItem] = useState<ApprovalItem | null>(null);
  const [actionReason, setActionReason] = useState("");
  const [rejectionCode, setRejectionCode] = useState("other");
  const [assignedMember, setAssignedMember] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [actionError, setActionError] = useState("");
  // Pricing at approval: Free (default) or one price per minute in US dollars.
  const [pricingMode, setPricingMode] = useState<"free" | "per_minute">("free");
  // % of each paid minute credited to the producer's withdrawable balance; "" = default share.
  const [producerSharePercent, setProducerSharePercent] = useState("");
  const [priceDollars, setPriceDollars] = useState("0.05");
  // Where an approved video or episode is shelved for viewers. Required before approving.
  const [approvalCategory, setApprovalCategory] = useState("");
  const [regionPreview, setRegionPreview] = useState<RegionRate[]>([]);
  const [countryPreview, setCountryPreview] = useState<CountryPrice[]>([]);
  // Prices typed for single countries, in normal money of the currency they pay in.
  const [countryOverrides, setCountryOverrides] = useState<Record<string, string>>({});
  const [regionPreviewError, setRegionPreviewError] = useState("");
  // Full review details for the open item.
  const [detail, setDetail] = useState<ApprovalDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  // Up to eight decimals of a dollar per minute (e.g. 0.00000001).
  const priceCents = dollarsToCents(priceDollars);
  const priceValid =
    pricingMode === "free" ||
    (Number.isFinite(priceCents) && priceCents >= 0.000001 && priceCents <= 5000);

  useEffect(() => {
    if (!activeItem || activeItem.id === "bulk") {
      setApprovalCategory("");
    } else {
      const submitted = String(activeItem.details["category"] ?? "").toLowerCase();
      const contentType = String(activeItem.details["contentType"] ?? "").toLowerCase();
      const match =
        TITLE_CATEGORY_OPTIONS.find((c) => c.toLowerCase() === submitted) ??
        (contentType === "series" || activeItem.itemType === "episode"
          ? "Series"
          : contentType === "movie"
            ? "Movies"
            : "");
      setApprovalCategory(match);
    }
  }, [activeItem]);

  useEffect(() => {
    if (!activeItem || activeItem.id === "bulk") {
      setDetail(null);
      setDetailError("");
      return;
    }
    let cancelled = false;
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    fetch(`/api/public/v1/zillionaire/approvals?detail=${encodeURIComponent(activeItem.id)}`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
    })
      .then(async (res) => {
        const json = (await res.json()) as ApprovalDetail & { error?: string };
        if (cancelled) return;
        if (!res.ok || !json.found)
          throw new Error(json.error || "Could not load the full details.");
        setDetail(json);
        setCountryOverrides({});
        // Start from the title's current price when it already has one.
        if (json.pricing?.pricingMode === "per_minute" && json.pricing.basePricePerMinuteUsdMinor) {
          setPricingMode("per_minute");
          setPriceDollars(centsToDollarsInput(json.pricing.basePricePerMinuteUsdMinor));
        } else {
          setPricingMode("free");
        }
      })
      .catch((err) => {
        if (!cancelled)
          setDetailError(err instanceof Error ? err.message : "Could not load details.");
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeItem, token]);

  useEffect(() => {
    if (!activeItem || pricingMode !== "per_minute" || !priceValid) {
      setRegionPreview([]);
      setCountryPreview([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch(`/api/public/v1/zillionaire/approvals?pricePreview=${priceCents}`, {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
      })
        .then(async (res) => {
          const json = (await res.json()) as {
            regions?: RegionRate[];
            countries?: CountryPrice[];
            error?: string;
          };
          if (cancelled) return;
          if (!res.ok) throw new Error(json.error || "Could not preview regional prices.");
          setRegionPreview(json.regions || []);
          setCountryPreview(json.countries || []);
          setRegionPreviewError("");
        })
        .catch((err) => {
          if (!cancelled)
            setRegionPreviewError(err instanceof Error ? err.message : "Preview failed.");
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeItem, pricingMode, priceCents, priceValid, token]);

  const fetchItems = useCallback(
    async (isBackground = false) => {
      if (!canReview) return;
      if (isBackground) setRefreshing(true);
      else setLoading(true);
      setError("");

      try {
        const queryParams = new URLSearchParams();
        if (typeFilter !== "all") queryParams.set("type", typeFilter);
        if (statusFilter && statusFilter !== "all") queryParams.set("status", statusFilter);

        const res = await fetch(`/api/public/v1/zillionaire/approvals?${queryParams.toString()}`, {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        });

        if (!res.ok) throw new Error("Failed to fetch approvals queue.");
        const json = (await res.json()) as ApprovalsResponse;
        setData(json);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Error loading approvals.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [token, typeFilter, statusFilter, canReview],
  );

  useEffect(() => {
    void fetchItems();
  }, [fetchItems]);

  const filteredItems = useMemo(() => {
    if (!data?.items) return [];
    if (!searchQuery.trim()) return data.items;
    const q = searchQuery.toLowerCase();
    return data.items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.submitterName.toLowerCase().includes(q) ||
        item.rawId.toLowerCase().includes(q) ||
        (item.submitterEmail && item.submitterEmail.toLowerCase().includes(q)),
    );
  }, [data, searchQuery]);

  const toggleSelect = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === filteredItems.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredItems.map((i) => i.id)));
    }
  };

  const handleDecision = async (
    action: "approve" | "reject" | "request_changes" | "assign" | "go_live",
    itemIds: string[],
  ) => {
    if (itemIds.length === 0) return;
    setActionBusy(true);
    setActionError("");
    setActionMessage("");

    try {
      const res = await fetch("/api/public/v1/zillionaire/approvals", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action,
          itemIds,
          notes: action === "go_live" ? "Published live by owner" : actionReason.trim(),
          reasonCode: action === "reject" ? rejectionCode : undefined,
          assignedTo: assignedMember.trim() || undefined,
          pricingMode: action === "approve" ? pricingMode : undefined,
          category: action === "approve" ? approvalCategory || undefined : undefined,
          producerSharePercent:
            action === "approve" &&
            producerSharePercent.trim() !== "" &&
            Number(producerSharePercent) >= 0 &&
            Number(producerSharePercent) <= 100
              ? Number(producerSharePercent)
              : undefined,
          basePricePerMinuteUsdMinor:
            action === "approve" && pricingMode === "per_minute" ? priceCents : undefined,
          countryOverrides:
            action === "approve" && pricingMode === "per_minute"
              ? countryOverridesForApi(countryOverrides)
              : undefined,
        }),
      });

      const result = (await res.json()) as {
        error?: string;
        success?: boolean;
        results?: Array<{
          id: string;
          success: boolean;
          error?: string;
          liveState?: "live" | "processing" | "no_source";
        }>;
      };
      if (!res.ok) throw new Error(result.error ?? "Failed to process decision.");
      const failed = (result.results || []).filter((r) => !r.success);
      if (failed.length > 0) {
        throw new Error(
          failed.length === 1
            ? `This item could not be updated: ${failed[0]?.error || "unknown error"}`
            : `${failed.length} items could not be updated. First error: ${failed[0]?.error || "unknown"}`,
        );
      }

      setActionMessage(
        action === "approve"
          ? `Approved under ${approvalCategory || "its category"} ${
              pricingMode === "free"
                ? "as free in every region"
                : `at $${centsToDollarsInput(priceCents)} per minute (converted for every country)`
            }. ${approvalLiveSummary(result.results || [])} The producer has been notified.`
          : "Decision applied. Notification sent to submitter.",
      );
      setSelectedIds(new Set());
      setActionReason("");
      setActiveItem(null);
      await fetchItems(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setActionBusy(false);
    }
  };

  // Removes an approved (or any) video or episode from viewers. It can be restored for 30 days
  // from Catalogue & Takedowns.
  const deleteTitle = async (item: ApprovalItem) => {
    const reason = window.prompt(
      `Delete "${item.title}"? It is removed from viewers now and can be restored for 30 days.\n\nReason (at least 3 characters):`,
    );
    if (!reason || reason.trim().length < 3) return;
    setActionBusy(true);
    setActionError("");
    setActionMessage("");
    try {
      const res = await fetch(
        `/api/public/v1/zillionaire/content-assets/${encodeURIComponent(item.rawId)}/actions`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ action: "delete", reason: reason.trim() }),
        },
      );
      const result = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!res.ok)
        throw new Error(result.message ?? result.error ?? "The title could not be deleted.");
      setActionMessage(`"${item.title}" was deleted and is no longer visible to viewers.`);
      setActiveItem(null);
      await fetchItems(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "The title could not be deleted.");
    } finally {
      setActionBusy(false);
    }
  };

  if (!canReview) {
    return (
      <div className="rounded-3xl border border-rose-500/30 bg-rose-950/20 p-12 text-center text-rose-200">
        <ShieldAlert className="mx-auto mb-3 h-12 w-12 text-rose-400" />
        <h3 className="text-lg font-extrabold text-white">Content Review Permission Required</h3>
        <p className="mx-auto mt-2 max-w-md text-xs text-rose-200/80">
          Decisions on videos, episodes, live streams, artwork, and creative campaigns require the
          "Content review" (content) or moderation role on your account.
        </p>
      </div>
    );
  }

  const pendingCount = data?.counts.pending ?? 0;
  const changesCount = data?.counts.changes_requested ?? 0;
  const overdueCount = data?.counts.overdue ?? 0;
  const urgentCount = data?.counts.urgent ?? 0;

  return (
    <div className="space-y-6">
      {/* 1. Header & Welcome Banner */}
      <ConsoleWelcomeBanner
        badgeText="CENTRAL WORKFLOW & COMPLIANCE"
        title="Approvals Everywhere & Review Hub"
        description="Nothing goes public without approval: verify rights declarations, proof documents, age ratings, duplicate fingerprint results, and preview media before approving, requesting changes, or rejecting."
        actionLabel="Export Queue"
        onAction={() => exportCsv(filteredItems)}
        secondaryActionLabel={refreshing ? "Refreshing..." : "Refresh Queue"}
        onSecondaryAction={() => void fetchItems(true)}
      />

      {/* 2. KPI Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <ConsoleKpiCard
          title="Pending Queue"
          value={pendingCount}
          subtitle="Awaiting reviewer decision"
          change={{ value: `${urgentCount} urgent priority`, positive: urgentCount === 0 }}
          icon={Inbox}
          variant="blue"
        />

        <ConsoleKpiCard
          title="Changes Requested"
          value={changesCount}
          subtitle="Returned to producer for revisions"
          change={{ value: "Awaiting creator update", positive: true }}
          icon={Edit3}
          variant="purple"
        />

        <ConsoleKpiCard
          title="Overdue SLAs"
          value={overdueCount}
          subtitle="Exceeded review deadline"
          change={{
            value: overdueCount > 0 ? "Urgent turnaround" : "On schedule",
            positive: overdueCount === 0,
          }}
          icon={Clock}
          variant="gold"
        />

        <ConsoleKpiCard
          title="Reviewed Total"
          value={(data?.counts.approved ?? 0) + (data?.counts.rejected ?? 0)}
          subtitle="Approved or rejected in ledger"
          change={{ value: "Audited decisions", positive: true }}
          icon={CheckCircle2}
          variant="green"
        />
      </div>

      {/* 3. Filter Navigation & Bulk Actions Bar */}
      <div className="rounded-2xl border border-blue-900/30 bg-[#071126]/90 p-4 shadow-lg backdrop-blur space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Category Chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: "all", label: "All Items" },
              { id: "video", label: "Videos / Movies", icon: Film },
              { id: "episode", label: "Episodes", icon: Layers },
              { id: "live_stream", label: "Live Streams", icon: Radio },
              { id: "artwork", label: "Artwork", icon: ImageIcon },
              { id: "channel", label: "Channels", icon: Tv },
              { id: "ad_creative", label: "Ad Creatives", icon: Megaphone },
              { id: "producer", label: "Producers", icon: UserCheck },
              { id: "provider", label: "Providers", icon: Radio },
              { id: "payout", label: "Payouts", icon: CreditCard },
              { id: "content_report", label: "Reports", icon: ShieldAlert },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setTypeFilter(tab.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                    typeFilter === tab.id
                      ? "bg-blue-600 text-white shadow-md shadow-blue-600/30"
                      : "bg-white/5 text-slate-400 hover:text-white hover:bg-white/10"
                  }`}
                >
                  {Icon && <Icon className="h-3.5 w-3.5" />}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Status Selector */}
          <div className="flex items-center gap-1 rounded-xl bg-black/40 border border-white/5 p-1">
            {[
              { id: "all", label: "All" },
              { id: "pending", label: "Pending" },
              { id: "changes_requested", label: "Changes" },
              { id: "approved", label: "Approved" },
              { id: "rejected", label: "Rejected" },
            ].map((s) => (
              <button
                key={s.id}
                onClick={() => setStatusFilter(s.id)}
                className={`px-3 py-1 rounded-lg text-xs font-bold capitalize transition ${
                  statusFilter === s.id
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {/* Search & Bulk Action Controls */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-white/5">
          <div className="relative w-full sm:w-80">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              placeholder="Search by title, producer, or ID..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-white/10 bg-[#040b1c] text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-400"
            />
          </div>

          {selectedIds.size > 0 && (
            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <span className="text-xs font-bold text-cyan-300">{selectedIds.size} selected</span>
              <button
                onClick={() => {
                  setActiveItem({
                    id: "bulk",
                    itemType: "video",
                    rawId: "bulk",
                    title: `Bulk Review (${selectedIds.size} items)`,
                    submitterUid: "multiple",
                    submitterName: "Multiple Submitters",
                    submittedAt: new Date().toISOString(),
                    slaDeadline: new Date().toISOString(),
                    slaHours: 24,
                    isOverdue: false,
                    status: "pending",
                    assignedTo: null,
                    priority: "high",
                    details: {},
                  });
                }}
                className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white text-xs font-extrabold shadow transition"
              >
                Review Bulk ({selectedIds.size})
              </button>
            </div>
          )}
        </div>
      </div>

      {/* BQ SQWAD Ads: ads accounts and ads waiting for approval. */}
      {canReview && <AdApprovalsSection />}

      {/* 4. Approvals Table */}
      <ConsoleCard
        title="Review Queue"
        subtitle={`Showing ${filteredItems.length} review items`}
        headerAction={
          <div className="flex items-center gap-2">
            <button
              onClick={toggleSelectAll}
              className="text-[11px] font-bold text-slate-400 hover:text-white transition"
            >
              {selectedIds.size === filteredItems.length && filteredItems.length > 0
                ? "Deselect All"
                : "Select All"}
            </button>
          </div>
        }
      >
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-400">Loading review queue...</div>
        ) : filteredItems.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <CheckCircle2 className="h-10 w-10 text-emerald-400 mx-auto" />
            <p className="text-sm font-bold text-white">Review Queue is Clear</p>
            <p className="text-xs text-slate-400">
              No items require decision under the selected filters.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="border-b border-white/10 bg-white/[0.02] text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="py-3 px-3 w-8">
                    <span className="sr-only">Select</span>
                  </th>
                  <th className="py-3 px-3">Type</th>
                  <th className="py-3 px-3">Title & Asset</th>
                  <th className="py-3 px-3">Submitter / Producer</th>
                  <th className="py-3 px-3">Rights & Fingerprint</th>
                  <th className="py-3 px-3">SLA Status</th>
                  <th className="py-3 px-3">Submitted</th>
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredItems.map((item) => {
                  const sla = formatSla(item.slaDeadline);
                  const isSelected = selectedIds.has(item.id);
                  const dup = item.details?.["duplicateResult"] as
                    Record<string, unknown> | undefined;
                  const isDup = dup?.["duplicateDetected"] === true;

                  return (
                    <tr
                      key={item.id}
                      className={`hover:bg-white/[0.02] transition ${
                        isSelected ? "bg-blue-600/[0.06]" : ""
                      }`}
                    >
                      <td className="py-3 px-3">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(item.id)}
                          className="rounded border-white/20 bg-black/40 text-blue-600 focus:ring-0"
                        />
                      </td>

                      <td className="py-3 px-3">
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-white/5 text-slate-300 border border-white/10">
                          {item.itemType.replace("_", " ")}
                        </span>
                      </td>

                      <td className="py-3 px-3 min-w-[200px]">
                        <p className="font-bold text-white truncate max-w-md">{item.title}</p>
                        <p className="text-[10px] text-slate-400 truncate">ID: {item.rawId}</p>
                      </td>

                      <td className="py-3 px-3">
                        <p className="font-semibold text-slate-200">{item.submitterName}</p>
                        {item.submitterEmail && (
                          <p className="text-[10px] text-slate-400">{item.submitterEmail}</p>
                        )}
                      </td>

                      <td className="py-3 px-3">
                        {isDup ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                            <AlertTriangle className="h-3 w-3" />
                            <span>Possible Duplicate</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                            <ShieldCheck className="h-3 w-3" />
                            <span>Unique Master</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                            sla.overdue
                              ? "bg-rose-500/20 text-rose-300 border border-rose-500/30"
                              : sla.urgent
                                ? "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                                : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          <span>{sla.label}</span>
                        </span>
                      </td>

                      <td className="py-3 px-3 text-slate-400 text-[11px]">
                        {new Date(item.submittedAt).toLocaleDateString([], {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>

                      <td className="py-3 px-3 text-right">
                        <button
                          onClick={() => {
                            setActiveItem(item);
                            setActionReason("");
                            setRejectionCode("other");
                            setActionError("");
                            setActionMessage("");
                          }}
                          className="px-3 py-1.5 rounded-xl bg-blue-600/20 hover:bg-blue-600 text-cyan-300 hover:text-white border border-blue-500/30 text-xs font-bold transition flex items-center gap-1 ml-auto"
                        >
                          <span>Review</span>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </ConsoleCard>

      {/* 5. Comprehensive Review & Decision Modal */}
      {activeItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md overflow-y-auto">
          <div className="relative w-full max-w-2xl rounded-3xl border border-blue-500/40 bg-[#07132e] p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-white/10 pb-4">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-400 bg-cyan-950/60 px-2.5 py-0.5 rounded-full border border-cyan-800/40">
                  {activeItem.id === "bulk"
                    ? "BULK REVIEW"
                    : activeItem.itemType.replace("_", " ").toUpperCase()}
                </span>
                <h3 className="text-base font-extrabold text-white mt-1.5">{activeItem.title}</h3>
                <p className="text-xs text-slate-400">
                  Submitter: {activeItem.submitterName} ({activeItem.submitterUid})
                </p>
              </div>
              <button
                onClick={() => setActiveItem(null)}
                className="text-slate-400 hover:text-white text-xs p-1"
              >
                ✕
              </button>
            </div>

            {activeItem.id !== "bulk" &&
              typeof activeItem.details["scheduledPublishAt"] === "string" &&
              activeItem.details["scheduledPublishAt"] && (
                <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-100">
                  Scheduled: goes live for viewers{" "}
                  <strong>
                    {describeSchedule(String(activeItem.details["scheduledPublishAt"]))}
                  </strong>{" "}
                  after you approve it. Until then only you can preview it.
                </div>
              )}

            {/* Media Preview Player */}
            {activeItem.id !== "bulk" && Boolean(activeItem.details["previewPlayer"]) && (
              <div className="rounded-2xl border border-white/10 bg-black/50 p-3 space-y-2">
                <p className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                  <Play className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Media Preview</span>
                </p>
                {(() => {
                  const p = activeItem.details["previewPlayer"] as Record<string, unknown>;
                  const previewUrl =
                    detail?.preview?.url || (p["previewUrl"] ? String(p["previewUrl"]) : null);
                  const posterUrl =
                    detail?.posterUrl || (p["posterUrl"] ? String(p["posterUrl"]) : null);
                  const mediaKind = String(p["mediaKind"] || "video");
                  const mimeType = detail?.preview?.mimeType || null;
                  if (detailLoading && !previewUrl) {
                    return (
                      <div className="p-6 text-center text-xs text-slate-400 bg-white/[0.02] rounded-xl border border-white/5">
                        Loading the uploaded file…
                      </div>
                    );
                  }
                  if (previewUrl && (mediaKind === "video" || mediaKind === "live_hls")) {
                    const browserPlayable =
                      !mimeType || mimeType === "video/mp4" || mimeType === "video/webm";
                    return (
                      <div className="space-y-1.5">
                        <video
                          key={previewUrl}
                          controls
                          preload="metadata"
                          playsInline
                          poster={posterUrl || undefined}
                          className="aspect-video w-full max-h-72 rounded-xl bg-black object-cover border border-white/10"
                        >
                          <source
                            src={previewUrl}
                            {...(mimeType && browserPlayable ? { type: mimeType } : {})}
                          />
                        </video>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                          <span>
                            {browserPlayable
                              ? "Private preview link, valid for 1 hour."
                              : `This file type (${mimeType}) may not play in the browser. Download it to watch.`}
                          </span>
                          <a
                            href={previewUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-bold text-cyan-300 hover:text-cyan-200"
                          >
                            <ExternalLink className="h-3 w-3" /> Open / download file
                          </a>
                        </div>
                      </div>
                    );
                  }
                  if (!previewUrl && detail?.preview?.error) {
                    return (
                      <div className="p-4 text-center text-xs text-amber-200 bg-amber-500/10 rounded-xl border border-amber-500/20">
                        {detail.preview.error}
                      </div>
                    );
                  }

                  if (previewUrl && (mediaKind === "video" || mediaKind === "live_hls")) {
                    return (
                      <video
                        controls
                        src={previewUrl}
                        poster={posterUrl || undefined}
                        className="aspect-video w-full max-h-60 rounded-xl bg-black object-cover border border-white/10"
                      />
                    );
                  }
                  if (previewUrl && mediaKind === "image") {
                    return (
                      <img
                        src={previewUrl}
                        alt="Creative preview"
                        className="w-full max-h-60 object-contain rounded-xl bg-black/60 border border-white/10"
                      />
                    );
                  }
                  if (posterUrl) {
                    return (
                      <img
                        src={posterUrl}
                        alt="Artwork poster"
                        className="w-full max-h-48 object-contain rounded-xl bg-black/60 border border-white/10"
                      />
                    );
                  }
                  return (
                    <div className="p-6 text-center text-xs text-slate-500 bg-white/[0.02] rounded-xl border border-white/5">
                      No direct preview stream available; check storage master.
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Declaration & Rights Proof */}
            {activeItem.id !== "bulk" && Boolean(activeItem.details["declaration"]) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-1.5">
                  <p className="font-bold text-slate-300">Rights Declaration:</p>
                  {(() => {
                    const d = activeItem.details["declaration"] as Record<string, unknown>;
                    return (
                      <div className="space-y-1 text-[11px]">
                        <div>
                          <span className="text-slate-500">License: </span>
                          <span className="text-slate-200 font-semibold">
                            {String(d["licenseType"] || "Commercial")}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Copyright Holder: </span>
                          <span className="text-slate-200">
                            {String(d["copyrightHolderName"] || "Producer")}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Production Year: </span>
                          <span className="text-slate-200">
                            {String(d["productionYear"] || new Date().getFullYear())}
                          </span>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-1.5">
                  <p className="font-bold text-slate-300">Proof of Rights:</p>
                  {(() => {
                    const pr =
                      (activeItem.details["proofOfRights"] as Record<string, unknown>) || {};
                    const hasProof = pr["hasProof"] === true;
                    const path = pr["evidencePath"] ? String(pr["evidencePath"]) : null;
                    return (
                      <div className="space-y-1 text-[11px]">
                        <div>
                          <span className="text-slate-500">Evidence Status: </span>
                          <span
                            className={
                              hasProof ? "text-emerald-400 font-bold" : "text-amber-400 font-bold"
                            }
                          >
                            {hasProof ? "Uploaded Proof on File" : "No Attachment"}
                          </span>
                        </div>
                        {path && (
                          <div className="truncate text-slate-400 font-mono text-[10px]">
                            {path}
                          </div>
                        )}
                        {(() => {
                          const age =
                            (activeItem.details["ageLimit"] as Record<string, unknown>) || {};
                          return (
                            <div>
                              <span className="text-slate-500">Age Rating: </span>
                              <span className="text-cyan-300 font-bold">
                                {String(age["ageRating"] || "PG")}
                              </span>
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })()}
                </div>
              </div>
            )}

            {/* Signed producer agreement attached to the title */}
            {activeItem.id !== "bulk" &&
              activeItem.details["agreement"] !== undefined &&
              (() => {
                const ag = (activeItem.details["agreement"] as Record<string, unknown>) || {};
                const attached = ag["attached"] === true;
                const required = ag["required"] !== false;
                return (
                  <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3.5 space-y-2 text-xs">
                    <p className="font-bold text-cyan-300">Agreement</p>
                    {attached ? (
                      <>
                        <p className="text-emerald-400 font-bold">
                          {ag["type"] === "title_addendum"
                            ? "Movie Licence Addendum signed"
                            : "Master Licence Agreement signed"}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          Signed by {String(ag["signedName"] ?? "—")} on{" "}
                          {ag["signedAt"] ? new Date(String(ag["signedAt"])).toLocaleString() : "—"}{" "}
                          · version {String(ag["version"] ?? "—")}
                        </p>
                        <button
                          type="button"
                          className="rounded-lg border border-cyan-400/40 px-3 py-1.5 text-[11px] font-bold text-cyan-300 hover:bg-cyan-400/10"
                          onClick={async () => {
                            const res = await fetch(
                              `/api/public/v1/producer/agreements/${encodeURIComponent(String(ag["agreementId"]))}/pdf`,
                              { headers: { authorization: `Bearer ${token}` } },
                            );
                            if (!res.ok) {
                              window.alert("Could not open the agreement.");
                              return;
                            }
                            const url = URL.createObjectURL(await res.blob());
                            window.open(url, "_blank", "noopener");
                            setTimeout(() => URL.revokeObjectURL(url), 60_000);
                          }}
                        >
                          Open agreement (PDF)
                        </button>
                      </>
                    ) : required ? (
                      <p className="text-amber-400 font-bold">
                        No signed agreement attached. This title can't be approved until the
                        producer attaches one under Producer → Agreements.
                      </p>
                    ) : (
                      <p className="text-slate-400">
                        Not needed: uploaded by BQ SQWAD in Zillionaire → Upload Studio.
                      </p>
                    )}
                  </div>
                );
              })()}

            {/* Who submitted it and where it came from */}
            {activeItem.id !== "bulk" && (
              <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3.5 space-y-3 text-xs">
                <p className="font-bold text-cyan-300 flex items-center gap-1.5 text-xs">
                  <UserCheck className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Submitted by</span>
                </p>
                {detailLoading && (
                  <p className="text-[11px] text-slate-400">Loading full details…</p>
                )}
                {detailError && (
                  <p className="error-callout rounded-xl p-3 text-xs" role="alert">
                    {detailError}
                  </p>
                )}
                {detail && (
                  <>
                    <DetailGrid
                      rows={[
                        ["Organization / producer", detail.submitter.organization],
                        ["Account name", detail.submitter.name],
                        ["Account email", detail.submitter.email],
                        ["Phone", detail.submitter.phone],
                        ["Account country", detail.submitter.country],
                        ["Account user ID", detail.submitter.uid],
                        ["Account created", formatWhen(detail.submitter.accountCreatedAt)],
                        ["Producer KYC", detail.submitter.producerKycStatus],
                        ["Producer public ID", detail.submitter.producerPublicId],
                        ["Producer page", detail.submitter.producerSlug],
                        [
                          "Channel",
                          recordString(detail.channel, ["title", "name"]) ??
                            recordString(detail.record, ["channelTitle", "channelId"]),
                        ],
                      ]}
                    />
                    {detail.origin && (
                      <>
                        <p className="font-bold text-cyan-300 text-xs pt-1">Where it came from</p>
                        <DetailGrid
                          rows={[
                            ["Uploaded from IP", recordString(detail.origin.submittedFrom, ["ip"])],
                            [
                              "Upload country",
                              recordString(detail.origin.submittedFrom, ["country"]),
                            ],
                            [
                              "Device / browser",
                              recordString(detail.origin.submittedFrom, ["userAgent"]),
                            ],
                            [
                              "Uploader email",
                              recordString(detail.origin.submittedFrom, ["uploaderEmail"]),
                            ],
                            ["Upload started", formatWhen(detail.origin.uploadStartedAt)],
                            ["Upload finished", formatWhen(detail.origin.uploadCompletedAt)],
                            ["Upload status", detail.origin.uploadStatus],
                            ["Upload session", detail.origin.uploadSessionId],
                            ["Storage bucket", detail.origin.storageBucket],
                            ["Storage account", detail.origin.storageDestinationId],
                            ["File name", detail.origin.filename],
                            ["File size", formatBytes(detail.origin.sizeBytes)],
                            ["File fingerprint", detail.origin.clientFileHash],
                            ["Storage path", detail.origin.storagePath],
                          ]}
                        />
                      </>
                    )}
                    {detail.evidenceUrl && (
                      <a
                        href={detail.evidenceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-[11px] font-bold text-cyan-300 hover:text-cyan-200"
                      >
                        <FileText className="h-3.5 w-3.5" /> Open rights evidence document
                      </a>
                    )}
                    {detail.history.length > 0 && (
                      <div className="space-y-1">
                        <p className="font-bold text-cyan-300 text-xs pt-1">History</p>
                        <ul className="space-y-1">
                          {detail.history.map((h, i) => (
                            <li
                              key={i}
                              className="text-[11px] text-slate-300 flex flex-wrap gap-x-2"
                            >
                              <span className="text-slate-500">{formatWhen(h.createdAt)}</span>
                              <span className="font-mono text-cyan-200">{h.action}</span>
                              <span className="text-slate-400">{h.actorEmail || h.actorUid}</span>
                              {h.reason && <span className="text-slate-400">· {h.reason}</span>}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <details className="rounded-xl border border-white/10 bg-black/30 p-2.5">
                      <summary className="cursor-pointer text-[11px] font-bold text-slate-300">
                        Every recorded field (title, account, producer, channel, upload)
                      </summary>
                      <div className="mt-2 space-y-3">
                        <AllFields title="Title record" value={detail.record} />
                        <AllFields title="Account" value={detail.account} />
                        <AllFields title="Producer / organization" value={detail.producer} />
                        <AllFields title="Channel" value={detail.channel} />
                        <AllFields title="Upload session" value={detail.uploadSession} />
                      </div>
                    </details>
                  </>
                )}
              </div>
            )}

            {/* Storage & Technical Specs */}
            {activeItem.id !== "bulk" && Boolean(activeItem.details["storage"]) && (
              <div className="rounded-2xl border border-blue-500/20 bg-blue-950/20 p-3.5 space-y-2 text-xs">
                <p className="font-bold text-cyan-300 flex items-center gap-1.5 text-xs">
                  <Database className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Storage & Technical Specs</span>
                </p>
                {(() => {
                  const s = activeItem.details["storage"] as Record<string, unknown>;
                  const sizeBytes = Number(s["sizeBytes"] || 0);
                  const formattedSize =
                    sizeBytes > 1024 * 1024 * 1024
                      ? (sizeBytes / (1024 * 1024 * 1024)).toFixed(2) + " GB"
                      : sizeBytes > 1024 * 1024
                        ? (sizeBytes / (1024 * 1024)).toFixed(2) + " MB"
                        : sizeBytes > 0
                          ? (sizeBytes / 1024).toFixed(0) + " KB"
                          : "Unknown";
                  const uploadedAt =
                    typeof s["uploadedAt"] === "string" &&
                    !Number.isNaN(Date.parse(s["uploadedAt"]))
                      ? new Date(s["uploadedAt"]).toLocaleString()
                      : "Unknown";
                  return (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[11px]">
                      <div>
                        <span className="text-slate-400 block text-[10px] uppercase font-bold">
                          Storage Bucket
                        </span>
                        <span className="font-mono text-cyan-200 font-semibold break-all">
                          {String(s["bucket"] || "bq-sqwad-source-media")}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px] uppercase font-bold">
                          File Size
                        </span>
                        <span className="text-white font-bold">{formattedSize}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px] uppercase font-bold">
                          Format / Codec
                        </span>
                        <span className="text-slate-200 font-mono">
                          {String(s["codec"] || "Unknown")}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px] uppercase font-bold">
                          Uploaded
                        </span>
                        <span className="text-slate-200">{uploadedAt}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px] uppercase font-bold">
                          Processing
                        </span>
                        <span className="text-slate-200 font-mono">
                          {String(s["transcodeStatus"] || "pending")}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px] uppercase font-bold">
                          File Name
                        </span>
                        <span className="text-slate-200 break-all">
                          {String(s["filename"] || "Unknown")}
                        </span>
                      </div>
                      <div className="col-span-2 sm:col-span-3">
                        <span className="text-slate-400 block text-[10px] uppercase font-bold">
                          Storage Path
                        </span>
                        <span className="font-mono text-[10px] text-slate-300 break-all select-all bg-black/40 px-2 py-1 rounded block mt-0.5 border border-white/5">
                          {String(s["storagePath"] || "Pending storage assignment")}
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Duplicate & Fingerprint Detection Alert */}
            {activeItem.id !== "bulk" && Boolean(activeItem.details["duplicateResult"]) && (
              <div>
                {(() => {
                  const dup = activeItem.details["duplicateResult"] as Record<string, unknown>;
                  const isDup = dup["duplicateDetected"] === true;
                  return isDup ? (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-1">
                      <p className="font-bold flex items-center gap-1.5 text-amber-300">
                        <AlertTriangle className="h-4 w-4" />
                        <span>Possible Duplicate Detected</span>
                      </p>
                      <p className="text-[11px]">
                        Matched against:{" "}
                        <span className="font-bold text-white">
                          {String(dup["duplicateOfTitle"] || "Existing catalog title")}
                        </span>
                      </p>
                      <p className="text-[10px] text-amber-300/80 font-mono">
                        Flag: {String(dup["reviewQueueFlag"] || "Exact match")}
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200 flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-400 flex-shrink-0" />
                      <div>
                        <p className="font-bold text-emerald-300">Unique Fingerprint Verified</p>
                        <p className="text-[10px] text-emerald-400/80">
                          {String(dup["reviewQueueFlag"] || "No copyright or duplicate flags.")}
                        </p>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Category: required before a video or episode can be approved */}
            {needsCategory(activeItem, selectedIds) && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3 space-y-2">
                <label
                  htmlFor="approval-category"
                  className="block text-xs font-bold text-amber-200"
                >
                  Category for viewers (required to approve)
                </label>
                <select
                  id="approval-category"
                  value={approvalCategory}
                  onChange={(e) => setApprovalCategory(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-[#030919] px-3 py-2 text-sm text-white"
                >
                  <option value="">Choose a category…</option>
                  {TITLE_CATEGORY_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400">
                  Approving puts the title live under this category, so viewers can find, search and
                  watch it.
                </p>
              </div>
            )}

            {/* Price: Free (default) or one price per minute, converted for every region */}
            {(activeItem.itemType === "video" ||
              activeItem.itemType === "episode" ||
              activeItem.itemType === "artwork") && (
              <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-3 space-y-2.5">
                <p className="text-xs font-bold text-cyan-200">
                  Price for viewers (charged per minute watched)
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPricingMode("free")}
                    className={`px-2.5 py-2 rounded-lg text-xs font-semibold border transition ${
                      pricingMode === "free"
                        ? "bg-emerald-500 text-black border-emerald-400 font-bold"
                        : "bg-white/5 text-slate-300 border-white/10 hover:bg-white/10"
                    }`}
                  >
                    Free in every region
                  </button>
                  <button
                    type="button"
                    onClick={() => setPricingMode("per_minute")}
                    className={`px-2.5 py-2 rounded-lg text-xs font-semibold border transition ${
                      pricingMode === "per_minute"
                        ? "bg-cyan-500 text-black border-cyan-400 font-bold"
                        : "bg-white/5 text-slate-300 border-white/10 hover:bg-white/10"
                    }`}
                  >
                    Charge per minute
                  </button>
                </div>
                {pricingMode === "per_minute" && (
                  <label className="block text-[11px] text-slate-300">
                    Producer share (% of each paid minute, goes to the producer's balance for
                    withdrawal). Leave empty for the default share.
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      inputMode="decimal"
                      value={producerSharePercent}
                      onChange={(e) => setProducerSharePercent(e.target.value)}
                      placeholder="e.g. 70"
                      className="mt-1 w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-xs text-white"
                    />
                  </label>
                )}
                {pricingMode === "per_minute" ? (
                  <div className="space-y-2">
                    <label className="block text-[11px] text-slate-300">
                      Price per minute in US dollars, up to 8 decimals (e.g. 0.05 = 5 cents a
                      minute, so a 90-minute film costs $4.50; 0.00000001 is the smallest)
                    </label>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-white">$</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0.00000001"
                        max={50}
                        step="any"
                        value={priceDollars}
                        onChange={(e) => setPriceDollars(e.target.value)}
                        className="w-40 rounded-lg border border-white/10 bg-[#030919] px-3 py-1.5 text-sm text-white"
                      />
                      <span className="text-xs text-slate-400">per minute</span>
                    </div>
                    {!priceValid && (
                      <p className="text-[11px] text-rose-300">
                        Enter a price between $0.00000001 and $50.00 per minute.
                      </p>
                    )}
                    {regionPreviewError && (
                      <p className="error-callout rounded-xl p-3 text-xs" role="alert">
                        {regionPreviewError}
                      </p>
                    )}
                    {regionPreview.length > 0 && (
                      <div className="max-h-48 overflow-y-auto rounded-lg border border-white/10">
                        <table className="w-full text-[11px]">
                          <thead className="bg-white/5 text-slate-400">
                            <tr>
                              <th className="text-left px-2 py-1">Currency</th>
                              <th className="text-right px-2 py-1">Per minute</th>
                              <th className="text-right px-2 py-1">90-min film</th>
                              <th className="text-right px-2 py-1">Region adj.</th>
                            </tr>
                          </thead>
                          <tbody>
                            {regionPreview.map((r) => (
                              <tr
                                key={r.currency}
                                className="border-t border-white/5 text-slate-200"
                              >
                                <td className="px-2 py-1 font-mono" title={r.countries.join(", ")}>
                                  {r.currency}
                                </td>
                                <td className="px-2 py-1 text-right">
                                  {formatMoney(r.ratePerMinute, r.currency)}
                                </td>
                                <td className="px-2 py-1 text-right">
                                  {formatMoney(r.ratePerMinute * 90, r.currency)}
                                </td>
                                <td className="px-2 py-1 text-right text-slate-400">
                                  {r.fixed
                                    ? "fixed"
                                    : r.adjustmentPercent
                                      ? `${r.adjustmentPercent > 0 ? "+" : ""}${r.adjustmentPercent}%`
                                      : "—"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {countryPreview.length > 0 && (
                      <CountryPriceList
                        countries={countryPreview}
                        overrides={countryOverrides}
                        onChange={setCountryOverrides}
                      />
                    )}
                    <p className="text-[10px] text-slate-400">
                      Type a price next to any country to set it yourself. Every other country pays
                      the converted price plus its percentage from Pricing → Country rules. You can
                      change the price later by opening this title again and pressing Update price.
                    </p>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    Viewers in every region watch this title for free. Choose "Charge per minute" to
                    set a price.
                  </p>
                )}
              </div>
            )}

            {/* Structured Rejection Code Selector (Only for reject) */}
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-300">
                Reason Code (Required for Rejection)
              </label>
              <select
                value={rejectionCode}
                onChange={(e) => setRejectionCode(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#030919] px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
              >
                {REJECTION_REASONS.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Decision Notes / Revision Instructions */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-300">
                Note to producer{" "}
                <span className="text-slate-500 font-normal">
                  (optional for approval, required to reject or request changes)
                </span>
              </label>
              <textarea
                rows={3}
                required
                placeholder="Explain the approval, requested changes, or rejection rationale (delivered to producer notification)..."
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#030919] p-3 text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-400"
              />
            </div>

            {/* Assignee Input */}
            <div className="space-y-1">
              <label className="block text-xs font-semibold text-slate-400">
                Assign to Team Member (Optional UID or email)
              </label>
              <input
                type="text"
                placeholder="operator@example.com"
                value={assignedMember}
                onChange={(e) => setAssignedMember(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#030919] px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-400"
              />
            </div>

            {actionError && (
              <p className="error-callout rounded-xl p-3 text-xs" role="alert">
                {actionError}
              </p>
            )}

            {actionMessage && (
              <p className="text-xs text-emerald-400 bg-emerald-500/10 p-2.5 rounded-xl border border-emerald-500/20">
                {actionMessage}
              </p>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-white/10">
              <button
                type="button"
                onClick={() => setActiveItem(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white"
              >
                Cancel
              </button>

              <button
                type="button"
                disabled={actionBusy || actionReason.trim().length < 3 || !assignedMember.trim()}
                onClick={() =>
                  handleDecision(
                    "assign",
                    activeItem.id === "bulk" ? Array.from(selectedIds) : [activeItem.id],
                  )
                }
                className="px-3.5 py-2 rounded-xl bg-blue-600/20 hover:bg-blue-600 text-blue-200 hover:text-white border border-blue-500/30 text-xs font-bold transition disabled:opacity-50"
              >
                Assign
              </button>

              <button
                type="button"
                disabled={actionBusy || actionReason.trim().length < 3}
                onClick={() =>
                  handleDecision(
                    "request_changes",
                    activeItem.id === "bulk" ? Array.from(selectedIds) : [activeItem.id],
                  )
                }
                className="px-3.5 py-2 rounded-xl bg-amber-600/20 hover:bg-amber-600 text-amber-300 hover:text-white border border-amber-500/30 text-xs font-bold transition disabled:opacity-50"
              >
                {actionBusy ? "Processing..." : "Request Changes"}
              </button>

              <button
                type="button"
                disabled={actionBusy || actionReason.trim().length < 3}
                onClick={() =>
                  handleDecision(
                    "reject",
                    activeItem.id === "bulk" ? Array.from(selectedIds) : [activeItem.id],
                  )
                }
                className="px-3.5 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 text-xs font-bold transition disabled:opacity-50"
              >
                {actionBusy ? "Processing..." : "Reject with Reason"}
              </button>

              {activeItem.id !== "bulk" &&
                (activeItem.itemType === "video" || activeItem.itemType === "episode") && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void deleteTitle(activeItem)}
                    className="px-3.5 py-2 rounded-xl bg-rose-950 hover:bg-rose-900 text-rose-300 border border-rose-800 text-xs font-bold transition disabled:opacity-50"
                  >
                    {actionBusy ? "Processing..." : "Delete Title"}
                  </button>
                )}

              {activeItem.status === "approved" && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() =>
                    handleDecision(
                      "go_live",
                      activeItem.id === "bulk" ? Array.from(selectedIds) : [activeItem.id],
                    )
                  }
                  className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black text-xs font-black shadow-lg shadow-cyan-500/30 transition disabled:opacity-50"
                >
                  {actionBusy ? "Processing..." : "Go Live Now"}
                </button>
              )}

              <button
                type="button"
                disabled={
                  actionBusy ||
                  !priceValid ||
                  (needsCategory(activeItem, selectedIds) && !approvalCategory)
                }
                onClick={() =>
                  handleDecision(
                    "approve",
                    activeItem.id === "bulk" ? Array.from(selectedIds) : [activeItem.id],
                  )
                }
                title="Approve"
                aria-label="Approve"
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-black shadow-lg shadow-emerald-500/40 ring-2 ring-emerald-300/40 transition disabled:opacity-50"
              >
                {actionBusy
                  ? "Processing..."
                  : activeItem.itemType === "video" ||
                      activeItem.itemType === "episode" ||
                      activeItem.itemType === "artwork"
                    ? `${activeItem.status === "approved" ? "Save & publish" : "Approve & publish"} · ${
                        pricingMode === "free" ? "Free" : `$${centsToDollarsInput(priceCents)}/min`
                      }`
                    : "Approve"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type RegionRate = {
  currency: string;
  countries: string[];
  ratePerMinuteMinor: number;
  ratePerMinute: number;
  adjustmentPercent: number;
  fixed: boolean;
};

type ApprovalDetail = {
  found: boolean;
  id: string;
  type: string;
  submitter: {
    uid: string | null;
    name: string | null;
    email: string | null;
    phone: string | null;
    country: string | null;
    accountCreatedAt: string | null;
    organization: string | null;
    producerKycStatus: string | null;
    producerPublicId: string | null;
    producerSlug: string | null;
  };
  origin: {
    submittedFrom: unknown;
    uploadSessionId: string | null;
    uploadStartedAt: string | null;
    uploadCompletedAt: string | null;
    uploadStatus: string | null;
    storageBucket: string | null;
    storageDestinationId: string | null;
    storagePath: string | null;
    filename: string | null;
    sizeBytes: number | null;
    clientFileHash: string | null;
  } | null;
  preview: { url: string | null; error: string | null; mimeType: string | null } | null;
  posterUrl: string | null;
  evidenceUrl: string | null;
  pricing: {
    pricingMode: string | null;
    basePricePerMinuteUsdMinor: number | null;
    ratePerMinuteByCurrency: unknown;
  } | null;
  record: unknown;
  account: unknown;
  producer: unknown;
  channel: unknown;
  uploadSession: unknown;
  history: Array<{
    action: string | null;
    actorUid: string | null;
    actorEmail: string | null;
    reason: string | null;
    createdAt: string | null;
  }>;
};

function recordString(value: unknown, keys: string[]): string | null {
  if (!value || typeof value !== "object") return null;
  for (const key of keys) {
    const v = (value as Record<string, unknown>)[key];
    if (typeof v === "string" && v.trim()) return v;
  }
  return null;
}

function formatWhen(value: string | null | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? value : new Date(ms).toLocaleString();
}

function formatBytes(bytes: number | null | undefined): string | null {
  if (typeof bytes !== "number" || bytes <= 0) return null;
  if (bytes > 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + " GB";
  if (bytes > 1024 ** 2) return (bytes / 1024 ** 2).toFixed(2) + " MB";
  return Math.round(bytes / 1024) + " KB";
}

function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 8,
    }).format(amount);
  } catch {
    return `${Number(amount.toFixed(8))} ${currency}`;
  }
}

function DetailGrid({ rows }: { rows: Array<[string, string | null | undefined]> }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <span className="text-slate-500 block text-[10px] uppercase font-bold">{label}</span>
          <span className="text-slate-200 break-all">{value || "—"}</span>
        </div>
      ))}
    </div>
  );
}

function fieldText(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function AllFields({ title, value }: { title: string; value: unknown }) {
  if (!value || typeof value !== "object") {
    return (
      <div>
        <p className="text-[10px] uppercase font-bold text-slate-500">{title}</p>
        <p className="text-[11px] text-slate-500">No record found.</p>
      </div>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return (
    <div>
      <p className="text-[10px] uppercase font-bold text-slate-400 mb-1">{title}</p>
      <dl className="grid grid-cols-1 gap-y-0.5 text-[10px]">
        {entries.map(([key, v]) => (
          <div key={key} className="flex gap-2 min-w-0">
            <dt className="w-40 flex-shrink-0 font-mono text-slate-500 truncate" title={key}>
              {key}
            </dt>
            <dd className="text-slate-300 break-all">{fieldText(v)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
