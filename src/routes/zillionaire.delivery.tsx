import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Server, Activity, Globe, Wifi, ShieldAlert, Cpu } from "lucide-react";
import { ConsolePageGuard, type ConsoleAccount } from "@/components/ConsolePageGuard";
import {
  ConsoleShell,
  ConsoleWelcomeBanner,
  ConsoleKpiCard,
  ConsoleCard,
} from "@/components/ConsoleShell";
import { getWebAuthHeaders } from "@/lib/firebase-web-auth";

export const Route = createFileRoute("/zillionaire/delivery")({
  component: ZillionaireDeliveryRoute,
  head: () => ({
    meta: [
      { title: "Delivery & HLS Network Monitor | Zillionaire Control Centre" },
      { name: "robots", content: "noindex, nofollow, noarchive" },
    ],
  }),
});

function ZillionaireDeliveryRoute() {
  return (
    <ConsolePageGuard requiredRole="viewer" requiredModule="delivery">
      {({ token, account, onLock }) => (
        <DeliveryInner token={token} account={account} {...(onLock ? { onLock } : {})} />
      )}
    </ConsolePageGuard>
  );
}

function measured(value: unknown, format: (v: number) => string): string {
  return typeof value === "number" && Number.isFinite(value) ? format(value) : "Not measured";
}

function DeliveryInner({
  token,
  account,
  onLock,
}: {
  token: string;
  account: ConsoleAccount;
  onLock?: () => void;
}) {
  const [metrics, setMetrics] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function loadData() {
      try {
        const res = await fetch("/api/public/v1/zillionaire/delivery", {
          headers: await getWebAuthHeaders(token),
        });
        if (res.ok) {
          const data = await res.json();
          setMetrics(data);
        }
      } catch {
        // leave the cards on "—" when the request fails
      } finally {
        setLoading(false);
      }
    }
    void loadData();
  }, [token]);

  return (
    <ConsoleShell
      consoleType="zillionaire"
      title="Delivery & HLS"
      tagline="Streaming Quality, Edge CDN Health & Real-time Egress Telemetry"
      account={account}
      activePath="/zillionaire/delivery"
      onLock={onLock}
    >
      <div className="space-y-6 p-4 sm:p-6 lg:p-8">
        <ConsoleWelcomeBanner
          icon={Server}
          badgeText="Infrastructure"
          title="Streaming & Delivery Network Health"
          description="Playback quality measured by the players: start time, buffering, errors, data delivered and where viewers watch from."
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <ConsoleKpiCard
            title="Active Streams"
            value={
              loading ? "…" : metrics?.activeStreams != null ? String(metrics.activeStreams) : "—"
            }
            icon={Activity}
            variant="blue"
            caption="Playback sessions open now"
          />
          <ConsoleKpiCard
            title="Average Start Time"
            value={measured(metrics?.averageStartupMs, (v) => `${(v / 1000).toFixed(1)} s`)}
            icon={Activity}
            variant="green"
            caption="Tap Play to first picture, last 24h"
          />
          <ConsoleKpiCard
            title="Rebuffer Ratio"
            value={measured(metrics?.rebufferingRatioPercent, (v) => `${v}%`)}
            icon={ShieldAlert}
            variant="gold"
            caption="Time spent buffering, last 24h"
          />
          <ConsoleKpiCard
            title="Playback Errors"
            value={measured(metrics?.playbackErrorRatePercent, (v) => `${v}%`)}
            icon={ShieldAlert}
            variant="gold"
            caption="Viewings that stopped with an error"
          />
          <ConsoleKpiCard
            title="Data Delivered"
            value={measured(metrics?.deliveredGb, (v) => `${v} GB`)}
            icon={Wifi}
            variant="blue"
            caption="Video downloaded by players, last 24h"
          />
          <ConsoleKpiCard
            title="Average Egress"
            value={measured(metrics?.egressBandwidthMbps, (v) => `${v} Mbps`)}
            icon={Wifi}
            variant="blue"
            caption="Data delivered ÷ 24 hours"
          />
          <ConsoleKpiCard
            title="Avg Bitrate"
            value={measured(metrics?.averageBitrateMbps, (v) => `${v} Mbps`)}
            icon={Cpu}
            variant="green"
            caption="Per viewer while watching"
          />
          <ConsoleKpiCard
            title="Viewings Measured"
            value={
              loading
                ? "…"
                : metrics?.playbackSessions != null
                  ? String(metrics.playbackSessions)
                  : "—"
            }
            icon={Server}
            variant="blue"
            caption="Player reports, last 24h"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <ConsoleCard
            title="Viewer Locations"
            subtitle="Where measured viewings came from, last 24h"
          >
            <div className="divide-y divide-white/5">
              {(metrics?.viewerLocations ?? []).length === 0 && (
                <p className="py-4 text-xs text-slate-400">
                  Not measured yet. Numbers appear after viewers watch on the website; the video
                  host does not report its CDN regions, so viewer countries are shown instead.
                </p>
              )}
              {(metrics?.viewerLocations ?? []).map(
                (place: { country: string; sessions: number; deliveredGb: number }) => (
                  <div key={place.country} className="flex items-center justify-between py-3">
                    <div className="flex items-center gap-3">
                      <Globe className="h-4 w-4 text-cyan-400" />
                      <span className="text-xs font-semibold text-white">{place.country}</span>
                    </div>
                    <div className="flex items-center gap-4 text-xs text-slate-400">
                      <span>{place.sessions} viewings</span>
                      <span>{place.deliveredGb} GB</span>
                    </div>
                  </div>
                ),
              )}
            </div>
          </ConsoleCard>
          <ConsoleCard
            title="Picture Quality"
            subtitle="Highest picture height reached per viewing"
          >
            <div className="divide-y divide-white/5">
              {Object.keys(metrics?.hlsVariantDistribution ?? {}).length === 0 && (
                <p className="py-4 text-xs text-slate-400">Not measured yet.</p>
              )}
              {Object.entries((metrics?.hlsVariantDistribution ?? {}) as Record<string, number>)
                .sort((x, y) => parseInt(y[0]) - parseInt(x[0]))
                .map(([rendition, count]) => (
                  <div key={rendition} className="flex items-center justify-between py-3 text-xs">
                    <span className="font-semibold text-white">{rendition}</span>
                    <span className="text-slate-400">{count} viewings</span>
                  </div>
                ))}
            </div>
          </ConsoleCard>
        </div>
        {metrics?.measuredAt ? (
          <p className="text-xs text-slate-500">
            Last updated {new Date(metrics.measuredAt).toLocaleString()}
          </p>
        ) : null}
      </div>
    </ConsoleShell>
  );
}
