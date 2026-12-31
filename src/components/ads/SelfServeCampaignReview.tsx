import { useState } from "react";
import { CheckCircle2, PauseCircle, PlayCircle, Save, StopCircle, XCircle } from "lucide-react";
import {
  CampaignStats,
  countryName,
  STATUS_LABEL,
  STATUS_STYLE,
  type Campaign,
} from "@/components/ads/campaign-ui";
import { formatMinorCurrency } from "@/lib/format-money";
import { getActiveWebIdToken, getWebAuthHeaders, restoreWebSession } from "@/lib/firebase-web-auth";
import { NumberInput } from "@/components/NumberInput";
import { AD_RATINGS, AD_RATING_LABEL, type AdRating } from "@/lib/ad-rating";

/**
 * Zillionaire review cards for self-serve ads: check the advertiser, the creative, the
 * countries and the budget, then approve, ask for changes, reject, pause or stop. Used on the
 * Approvals page and on the BQ SQWAD Ads page so both show the same review.
 */

async function api(url: string, init: RequestInit = {}) {
  let token = await getActiveWebIdToken();
  if (!token) token = await restoreWebSession();
  const response = await fetch(url, {
    ...init,
    cache: "no-store",
    headers: {
      ...(await getWebAuthHeaders(token)),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: { message?: string };
  };
  if (!response.ok) throw new Error(body.error?.message ?? "The request failed.");
  return body;
}

function LinkLine({ label, url }: { label: string; url: string | null }) {
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="block truncate text-xs text-primary underline"
    >
      {label}: {url}
    </a>
  );
}

export function CampaignCards({
  campaigns,
  empty,
  onDone,
  onError,
}: {
  campaigns: Campaign[];
  empty: string;
  onDone: (text: string) => Promise<void>;
  onError: (text: string) => void;
}) {
  if (campaigns.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
        {empty}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {campaigns.map((campaign) => (
        <CampaignCard key={campaign.id} campaign={campaign} onDone={onDone} onError={onError} />
      ))}
    </div>
  );
}

const AUDIENCE_LABEL = {
  everyone: "Everyone (signed in and signed out)",
  signed_in: "Only signed-in viewers",
  signed_out: "Only signed-out visitors",
} as const;

function AudienceAndDays({
  audience,
  setAudience,
  days,
  setDays,
}: {
  audience: keyof typeof AUDIENCE_LABEL;
  setAudience: (a: keyof typeof AUDIENCE_LABEL) => void;
  days: number;
  setDays: (d: number) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm font-semibold">
        Who sees this ad
        <select
          value={audience}
          onChange={(e) => setAudience(e.target.value as keyof typeof AUDIENCE_LABEL)}
          className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-2 text-sm font-normal"
        >
          {Object.entries(AUDIENCE_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm font-semibold">
        Runs for (days from approval)
        <NumberInput
          min={1}
          max={365}
          integer
          fallback={1}
          value={days}
          onValueChange={(n) => setDays(Math.round(n))}
          className="mt-1 block w-full rounded-lg border border-border bg-background px-2 py-2 text-sm font-normal"
        />
      </label>
    </div>
  );
}

/** Watch the ad, then set its age rating. 18+ ads only reach viewers who are 18 or older. */
function RatingChooser({
  rating,
  setRating,
  uploaderRating,
}: {
  rating: AdRating;
  setRating: (r: AdRating) => void;
  uploaderRating: AdRating;
}) {
  return (
    <div>
      <p className="text-sm font-semibold">Age rating</p>
      <div className="mt-1 flex flex-wrap gap-2">
        {AD_RATINGS.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => setRating(value)}
            className={`min-h-9 rounded-full border px-4 text-xs font-bold ${rating === value ? (value === "18" ? "border-red-600 bg-red-600 text-white" : "border-emerald-600 bg-emerald-600 text-white") : "border-border bg-background"}`}
          >
            {AD_RATING_LABEL[value]}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Uploader rated it {AD_RATING_LABEL[uploaderRating]}.{" "}
        {rating === "18"
          ? "Only signed-in viewers who are 18+ by the date of birth they gave at registration will see it."
          : "Every viewer sees it, signed in or not."}
      </p>
    </div>
  );
}

/**
 * Pick the countries an ad shows in. Ads paid for every country can be limited to any
 * countries (none picked = everywhere); ads paid for some countries can use any of those.
 * Used when approving and again while the ad is live.
 */
function CountryChooser({
  paidFor,
  countries,
  setCountries,
}: {
  paidFor: string[];
  countries: string[];
  setCountries: (next: string[]) => void;
}) {
  const [addCode, setAddCode] = useState("");
  const worldwide = paidFor.length === 0;
  const options = worldwide ? countries : paidFor;
  return (
    <div>
      <p className="text-sm font-semibold">
        Countries to show in{" "}
        {worldwide
          ? countries.length === 0
            ? "(paid for every country — showing everywhere; add codes to limit it)"
            : "(paid for every country — remove all to show everywhere)"
          : "(only countries the advertiser paid for)"}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((code) => (
          <button
            key={code}
            type="button"
            onClick={() =>
              setCountries(
                countries.includes(code)
                  ? countries.filter((c) => c !== code)
                  : [...countries, code],
              )
            }
            className={`rounded-full border px-3 py-1 text-xs font-bold ${countries.includes(code) ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
          >
            {countryName(code)}
          </button>
        ))}
        {worldwide && (
          <span className="flex gap-1">
            <input
              value={addCode}
              onChange={(e) => setAddCode(e.target.value.toUpperCase())}
              maxLength={2}
              placeholder="Code"
              className="w-16 rounded-lg border border-border bg-background px-2 text-xs uppercase"
              aria-label="Add a country code"
            />
            <button
              type="button"
              className="rounded-lg border border-border px-2 text-xs"
              onClick={() => {
                if (/^[A-Z]{2}$/.test(addCode) && !countries.includes(addCode))
                  setCountries([...countries, addCode]);
                setAddCode("");
              }}
            >
              Add
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

function CampaignCard({
  campaign,
  onDone,
  onError,
}: {
  campaign: Campaign;
  onDone: (text: string) => Promise<void>;
  onError: (text: string) => void;
}) {
  const [note, setNote] = useState(campaign.reviewNote ?? "");
  const [countries, setCountries] = useState<string[]>(campaign.territoryCodes);
  const [busy, setBusy] = useState(false);
  const [audience, setAudience] = useState<NonNullable<Campaign["audience"]>>(
    campaign.audience ?? "everyone",
  );
  const [paused, setPaused] = useState<string[]>(campaign.pausedCountries ?? []);
  const [days, setDays] = useState<number>(
    (campaign as Campaign & { durationDays?: number }).durationDays ?? 30,
  );
  const uploaderRating: AdRating = campaign.advertiserAgeRating ?? campaign.ageRating ?? "all";
  const [rating, setRating] = useState<AdRating>(campaign.ageRating ?? uploaderRating);
  const paidFor = campaign.paidTerritoryCodes ?? campaign.territoryCodes;
  const worldwide = paidFor.length === 0;
  const shownCountries = countries.length
    ? countries
    : Object.keys(campaign.viewsByCountry).filter((c) => c !== "ZZ");

  const act = async (action: "approve" | "reject" | "pause" | "resume" | "stop" | "update") => {
    if (
      action === "stop" &&
      !window.confirm("Stop this ad? It disappears and the unused budget is refunded.")
    )
      return;
    setBusy(true);
    try {
      await api(
        `/api/public/v1/zillionaire/ads/self-serve/${encodeURIComponent(campaign.id)}/review`,
        {
          method: "POST",
          body: JSON.stringify({
            action,
            note: note.trim() || null,
            ...(action === "approve" || action === "update" ? { territoryCodes: countries } : {}),
            ...(action === "approve" || action === "update"
              ? { audience, durationDays: days, ageRating: rating }
              : {}),
            ...(action === "update" ? { pausedCountries: paused } : {}),
          }),
        },
      );
      await onDone(
        {
          approve: `“${campaign.title}” is approved and now showing.`,
          reject: `“${campaign.title}” was rejected and the budget refunded.`,
          pause: `“${campaign.title}” is paused.`,
          resume: `“${campaign.title}” is running again.`,
          stop: `“${campaign.title}” was stopped and the unused budget refunded.`,
          update: `“${campaign.title}” settings saved.`,
        }[action],
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="w-full lg:w-72">
          <img
            src={campaign.creativeUrl}
            alt={campaign.title}
            className="h-24 w-full rounded-xl object-cover"
            referrerPolicy="no-referrer"
          />
          {campaign.videoUrl && (
            <video
              src={campaign.videoUrl}
              controls
              muted
              className="mt-2 w-full rounded-xl"
              preload="metadata"
            />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-bold">{campaign.title}</h3>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_STYLE[campaign.status] ?? ""}`}
            >
              {STATUS_LABEL[campaign.status] ?? campaign.status}
            </span>
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs capitalize">
              {campaign.format}
            </span>
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs">{campaign.category}</span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${(campaign.ageRating ?? "all") === "18" ? "bg-red-100 text-red-700" : "bg-emerald-100 text-emerald-700"}`}
            >
              {AD_RATING_LABEL[campaign.ageRating ?? "all"]}
            </span>
          </div>
          <p className="text-sm">
            {campaign.advertiserName} ·{" "}
            <span className="text-muted-foreground">{campaign.advertiserEmail}</span>
          </p>
          <p className="text-xs text-muted-foreground">
            {campaign.viewsTarget.toLocaleString()} views · held{" "}
            {formatMinorCurrency(campaign.budgetHeldMinor, campaign.currency)} ·{" "}
            {campaign.platforms.join(" & ")} · {campaign.placements.join(", ")}
          </p>
          <LinkLine label="Tap goes to" url={campaign.clickUrl} />
          <LinkLine label="Privacy policy" url={campaign.privacyPolicyUrl} />
          <LinkLine label="Terms" url={campaign.termsUrl} />
          <LinkLine label="ARCON certificate" url={campaign.arconCertificateUrl} />
          {campaign.arconCertificateNumber && (
            <p className="text-xs">
              ARCON certificate number: <strong>{campaign.arconCertificateNumber}</strong>
            </p>
          )}
          {campaign.assetId && (
            <p className="text-xs">
              Promotes title:{" "}
              <a
                className="text-primary underline"
                href={`/content/${campaign.assetId}`}
                target="_blank"
                rel="noreferrer"
              >
                {campaign.assetId}
              </a>
            </p>
          )}
          {campaign.endsAt && (
            <p className="text-xs text-muted-foreground">
              Ends {new Date(campaign.endsAt).toLocaleString()}
            </p>
          )}
          {campaign.excludedTerritoryCodes.length > 0 && (
            <p className="text-xs text-amber-700">
              No ARCON certificate — never shown in{" "}
              {campaign.excludedTerritoryCodes.map(countryName).join(", ")}.
            </p>
          )}
        </div>
      </div>

      {campaign.status === "PENDING_REVIEW" && (
        <div className="mt-4 space-y-3 rounded-xl bg-muted/50 p-4">
          <RatingChooser rating={rating} setRating={setRating} uploaderRating={uploaderRating} />
          <CountryChooser paidFor={paidFor} countries={countries} setCountries={setCountries} />
          <AudienceAndDays
            audience={audience}
            setAudience={setAudience}
            days={days}
            setDays={setDays}
          />
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder="Note to the advertiser (required to reject)"
            className="w-full rounded-xl border border-border bg-background p-2 text-sm"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || (!worldwide && countries.length === 0)}
              onClick={() => void act("approve")}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-bold text-white disabled:opacity-50"
            >
              <CheckCircle2 size={16} /> Approve
            </button>
            <button
              type="button"
              disabled={busy || note.trim().length < 3}
              onClick={() => void act("reject")}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-red-300 px-4 text-sm font-bold text-red-600 disabled:opacity-50"
            >
              <XCircle size={16} /> Reject & refund
            </button>
          </div>
        </div>
      )}

      {campaign.status !== "PENDING_REVIEW" && (
        <div className="mt-4 space-y-3">
          <CampaignStats campaign={campaign} />
          {(campaign.status === "ACTIVE" || campaign.status === "PAUSED") && (
            <div className="space-y-3 rounded-xl bg-muted/50 p-4">
              <RatingChooser
                rating={rating}
                setRating={setRating}
                uploaderRating={uploaderRating}
              />
              <AudienceAndDays
                audience={audience}
                setAudience={setAudience}
                days={days}
                setDays={setDays}
              />
              <CountryChooser paidFor={paidFor} countries={countries} setCountries={setCountries} />
              {shownCountries.length > 0 && (
                <div>
                  <p className="text-sm font-semibold">
                    Pause or resume a country for now (tap to switch it off or on)
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {shownCountries.map((code) => {
                      const off = paused.includes(code);
                      return (
                        <button
                          key={code}
                          type="button"
                          onClick={() =>
                            setPaused(off ? paused.filter((c) => c !== code) : [...paused, code])
                          }
                          className={`rounded-full border px-3 py-1 text-xs font-bold ${off ? "border-border text-muted-foreground line-through" : "border-emerald-600 bg-emerald-600 text-white"}`}
                        >
                          {countryName(code)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("update")}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50"
              >
                <Save size={16} /> Save rating, audience, countries and days
              </button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {campaign.status === "ACTIVE" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("pause")}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold"
              >
                <PauseCircle size={16} /> Pause
              </button>
            )}
            {campaign.status === "PAUSED" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("resume")}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold"
              >
                <PlayCircle size={16} /> Resume
              </button>
            )}
            {(campaign.status === "ACTIVE" || campaign.status === "PAUSED") && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void act("stop")}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-red-300 px-4 text-sm font-semibold text-red-600"
              >
                <StopCircle size={16} /> Stop & refund
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
