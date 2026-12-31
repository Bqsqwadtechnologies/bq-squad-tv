import { BarChart3, CheckCircle2, MousePointerClick, PlayCircle, Wallet } from "lucide-react";
import { formatMinorCurrency } from "@/lib/format-money";

export type Campaign = {
  id: string;
  title: string;
  advertiserName: string;
  format: "banner" | "video" | "promo";
  promoStyle?: "banner" | "video" | null;
  category: string;
  /** Age rating in force: "all" shows to everyone, "18" only to viewers 18+. */
  ageRating?: "all" | "18";
  /** The rating the uploader picked. */
  advertiserAgeRating?: "all" | "18";
  ageRatingReviewedAt?: string | null;
  creativeUrl: string;
  videoUrl: string | null;
  clickUrl: string;
  privacyPolicyUrl: string;
  termsUrl: string;
  arconCertificateUrl: string | null;
  arconCertificateNumber?: string | null;
  assetId?: string | null;
  pausedCountries?: string[];
  audience?: "everyone" | "signed_in" | "signed_out";
  budgetRequiredMinor?: number;
  endsAt?: string | null;
  submittedAt?: string | null;
  lastViewAt?: string | null;
  placements: string[];
  platforms: string[];
  territoryCodes: string[];
  /** Countries the advertiser paid for (empty = every country). */
  paidTerritoryCodes?: string[];
  excludedTerritoryCodes: string[];
  status: string;
  reviewNote: string | null;
  viewsTarget: number;
  chargedViews: number;
  impressions: number;
  clicks: number;
  viewsByCountry: Record<string, number>;
  clicksByCountry: Record<string, number>;
  spentByCountryMicro: Record<string, number>;
  currency: string;
  budgetHeldMinor: number;
  spentMinor: number;
  refundedMinor: number;
  advertiserUid: string;
  advertiserEmail: string | null;
  createdAt: string | null;
  approvedAt: string | null;
  stoppedAt: string | null;
};

const regionNames =
  typeof Intl !== "undefined" && "DisplayNames" in Intl
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;
export const countryName = (code: string) => {
  if (code === "ZZ") return "Unknown";
  try {
    return regionNames?.of(code) ?? code;
  } catch {
    return code;
  }
};

export const STATUS_STYLE: Record<string, string> = {
  AWAITING_FUNDS: "bg-orange-100 text-orange-800",
  PENDING_REVIEW: "bg-amber-100 text-amber-800",
  ACTIVE: "bg-emerald-100 text-emerald-800",
  PAUSED: "bg-slate-200 text-slate-700",
  STOPPED: "bg-slate-200 text-slate-700",
  REJECTED: "bg-red-100 text-red-700",
  COMPLETED: "bg-blue-100 text-blue-800",
};
export const STATUS_LABEL: Record<string, string> = {
  AWAITING_FUNDS: "Waiting for deposit",
  PENDING_REVIEW: "Waiting for approval",
  ACTIVE: "Running",
  PAUSED: "Paused by BQ SQWAD",
  STOPPED: "Stopped",
  REJECTED: "Not approved",
  COMPLETED: "Finished",
};

export function CampaignStats({ campaign }: { campaign: Campaign }) {
  const ctr = campaign.chargedViews > 0 ? (campaign.clicks / campaign.chargedViews) * 100 : 0;
  const progress =
    campaign.viewsTarget > 0
      ? Math.min(100, (campaign.chargedViews / campaign.viewsTarget) * 100)
      : 0;
  const remaining = Math.max(
    0,
    campaign.budgetHeldMinor - campaign.spentMinor - campaign.refundedMinor,
  );
  const countries = Object.entries(campaign.viewsByCountry).sort((a, b) => b[1] - a[1]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: "Views", value: campaign.chargedViews.toLocaleString(), icon: PlayCircle },
          { label: "Impressions", value: campaign.impressions.toLocaleString(), icon: BarChart3 },
          { label: "Taps", value: campaign.clicks.toLocaleString(), icon: MousePointerClick },
          { label: "Tap rate", value: `${ctr.toFixed(2)}%`, icon: CheckCircle2 },
          {
            label: "Spent",
            value: formatMinorCurrency(campaign.spentMinor, campaign.currency),
            icon: Wallet,
          },
        ].map(({ label, value, icon: Icon }) => (
          <div key={label} className="rounded-2xl bg-slate-50 p-3">
            <p className="flex items-center gap-1 text-xs text-slate-500">
              <Icon size={12} /> {label}
            </p>
            <p className="mt-1 text-lg font-black">{value}</p>
          </div>
        ))}
      </div>
      <div>
        <div className="flex justify-between text-xs text-slate-500">
          <span>
            {campaign.chargedViews.toLocaleString()} of {campaign.viewsTarget.toLocaleString()}{" "}
            views
            {campaign.endsAt ? ` · ends ${new Date(campaign.endsAt).toLocaleDateString()}` : ""}
          </span>
          <span>
            {campaign.refundedMinor > 0
              ? `Returned to ads account: ${formatMinorCurrency(campaign.refundedMinor, campaign.currency)}`
              : `Budget left: ${formatMinorCurrency(remaining, campaign.currency)}`}
          </span>
        </div>
        <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200">
          <div className="h-full rounded-full bg-blue-700" style={{ width: `${progress}%` }} />
        </div>
      </div>
      {countries.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="py-1 font-semibold">Country</th>
              <th className="py-1 font-semibold">Views</th>
              <th className="py-1 font-semibold">Taps</th>
              <th className="py-1 text-right font-semibold">Spent</th>
            </tr>
          </thead>
          <tbody>
            {countries.map(([code, views]) => (
              <tr key={code} className="border-t border-slate-100">
                <td className="py-1.5">{countryName(code)}</td>
                <td className="py-1.5">{views.toLocaleString()}</td>
                <td className="py-1.5">{(campaign.clicksByCountry[code] ?? 0).toLocaleString()}</td>
                <td className="py-1.5 text-right">
                  {formatMinorCurrency(
                    Math.ceil((campaign.spentByCountryMicro[code] ?? 0) / 1_000_000),
                    campaign.currency,
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
