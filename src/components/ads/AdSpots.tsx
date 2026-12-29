import { useEffect, useState } from "react";
import { spotsAt, type AdSpotAt, type NumberedAdSpot } from "@/lib/ad-spots";
import { loadAds, type AdSlot } from "./ad-client";
import { AdRotator } from "./AdRotator";
import { VideoAdCard } from "./VideoAdCard";

/** The ad places the Zillionaire set for one page, as sent with the page's ads. */
export function useAdSpots(slot: AdSlot, page: string): NumberedAdSpot[] {
  const [spots, setSpots] = useState<NumberedAdSpot[]>([]);
  useEffect(() => {
    let alive = true;
    void loadAds(slot).then((payload) => {
      if (alive) setSpots((payload?.spots ?? []).filter((spot) => spot.page === page));
    });
    return () => {
      alive = false;
    };
  }, [slot, page]);
  return spots;
}

/**
 * The wide banners set for one gap of the page. `present` lists the gaps the page has right now;
 * banners set for a gap the page lacks move down to the next one.
 */
export function AdGap({
  slot,
  spots,
  gap,
  present,
  className = "",
}: {
  slot: "home_banner" | "web_banner";
  spots: NumberedAdSpot[];
  gap: number;
  present: number[];
  className?: string;
}) {
  const here = spotsAt(
    spots.filter((spot) => spot.kind === "banner"),
    gap,
    present,
  );
  if (!here.length) return null;
  return (
    <>
      {here.map((spot) => (
        <AdRotator
          key={spot.id}
          slot={slot}
          place={spot.place}
          places={spot.places}
          className={className}
        />
      ))}
    </>
  );
}

/** Video ad places set for one row of titles, at its start, middle or end. */
export function rowVideoSpots(
  spots: NumberedAdSpot[],
  row: number,
  present: number[],
  at: AdSpotAt,
): NumberedAdSpot[] {
  return spotsAt(
    spots.filter((spot) => spot.kind === "video"),
    row,
    present,
  ).filter((spot) => spot.at === at);
}

/** Video ad cards for one row at one point (start, middle or end). */
export function RowVideoAds({
  slot,
  spots,
  row,
  present,
  at,
  fill = false,
}: {
  slot: AdSlot;
  spots: NumberedAdSpot[];
  row: number;
  present: number[];
  at: AdSpotAt;
  fill?: boolean;
}) {
  const here = rowVideoSpots(spots, row, present, at);
  if (!here.length) return null;
  return (
    <>
      {here.map((spot) => (
        <VideoAdCard
          key={spot.id}
          slot={slot}
          place={spot.place}
          places={spot.places}
          fill={fill}
        />
      ))}
    </>
  );
}
