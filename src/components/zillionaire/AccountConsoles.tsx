import { formatMinorCurrency } from "@/lib/format-money";

export type AccountConsoles = {
  ads: {
    status: string;
    balanceMinor: number;
    currency: string;
    businessName: string | null;
  } | null;
  producer: {
    verificationStatus: string;
    planStatus: string;
    earningsBalanceByCurrency: Record<string, number>;
  } | null;
  provider: { providerId: string; providerName: string | null; status: string } | null;
};

const pretty = (value: string) => value.replace(/_/g, " ").toLowerCase();

/** Small tags in the search results: Ads / Producer / Provider. */
export function AccountConsoleBadges({ consoles }: { consoles?: AccountConsoles | null | undefined }) {
  if (!consoles) return null;
  const tags: Array<{ key: string; label: string; className: string }> = [];
  if (consoles.ads)
    tags.push({
      key: "ads",
      label: "Ads",
      className: "bg-amber-950 text-amber-300 border-amber-800",
    });
  if (consoles.producer)
    tags.push({
      key: "producer",
      label: "Producer",
      className: "bg-violet-950 text-violet-300 border-violet-800",
    });
  if (consoles.provider)
    tags.push({
      key: "provider",
      label: "Provider",
      className: "bg-emerald-950 text-emerald-300 border-emerald-800",
    });
  if (tags.length === 0) return null;
  return (
    <>
      {tags.map((tag) => (
        <span
          key={tag.key}
          title={`Has a ${tag.label.toLowerCase()} ${tag.key === "ads" ? "account" : "console"}`}
          className={`text-[10px] px-1.5 py-0.5 rounded border ${tag.className}`}
        >
          {tag.label}
        </span>
      ))}
    </>
  );
}

/** Full summary on the account's detail view. */
export function AccountConsolesPanel({ consoles }: { consoles?: AccountConsoles | null | undefined }) {
  if (!consoles) return null;
  const card = "p-3 rounded-lg border bg-slate-950 space-y-1";
  return (
    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
      <div className={`${card} ${consoles.ads ? "border-amber-800" : "border-slate-800"}`}>
        <div className="font-bold text-slate-300">Ads account</div>
        {consoles.ads ? (
          <>
            <div className="text-white">
              {formatMinorCurrency(consoles.ads.balanceMinor, consoles.ads.currency)}
            </div>
            <div className="capitalize text-slate-400">{pretty(consoles.ads.status)}</div>
            {consoles.ads.businessName && (
              <div className="text-slate-400">{consoles.ads.businessName}</div>
            )}
            <a href="/zillionaire/advertisers" className="text-cyan-300 hover:underline">
              Open in Advertisers
            </a>
          </>
        ) : (
          <div className="text-slate-500">None</div>
        )}
      </div>
      <div className={`${card} ${consoles.producer ? "border-violet-800" : "border-slate-800"}`}>
        <div className="font-bold text-slate-300">Producer console</div>
        {consoles.producer ? (
          <>
            <div className="capitalize text-white">
              KYC {pretty(consoles.producer.verificationStatus)}
            </div>
            <div className="capitalize text-slate-400">
              Plan {pretty(consoles.producer.planStatus)}
            </div>
            {Object.entries(consoles.producer.earningsBalanceByCurrency).map(([cur, minor]) => (
              <div key={cur} className="text-slate-400">
                Earnings {formatMinorCurrency(minor, cur)}
              </div>
            ))}
            <a href="/zillionaire/producers" className="text-cyan-300 hover:underline">
              Open in Producers
            </a>
          </>
        ) : (
          <div className="text-slate-500">None</div>
        )}
      </div>
      <div className={`${card} ${consoles.provider ? "border-emerald-800" : "border-slate-800"}`}>
        <div className="font-bold text-slate-300">Provider console</div>
        {consoles.provider ? (
          <>
            <div className="text-white">
              {consoles.provider.providerName || consoles.provider.providerId}
            </div>
            <div className="capitalize text-slate-400">{pretty(consoles.provider.status)}</div>
            <a href="/zillionaire/providers" className="text-cyan-300 hover:underline">
              Open in Providers
            </a>
          </>
        ) : (
          <div className="text-slate-500">None</div>
        )}
      </div>
    </div>
  );
}
