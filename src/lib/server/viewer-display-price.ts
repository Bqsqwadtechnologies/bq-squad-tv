import type { Firestore } from "./firebase-admin";
import { getWallet } from "./api";
import { currencyForCountry, minorUnitDigits } from "./currency";
import { getPricingConfig, type PricingConfig } from "./pricing";
import { priceRates } from "./residency";
import { viewerRateMinor, type UsdRates } from "./live-title-rate";

/** The currency a viewer pays in: their wallet's, else their country's. */
export async function viewerCurrencyFor(
  fs: Firestore,
  uid: string | null | undefined,
  viewerCountry: string | null | undefined,
): Promise<string> {
  if (uid) {
    const wallet = await getWallet(fs, uid).catch(() => null);
    if (wallet?.currency) return wallet.currency;
  }
  return currencyForCountry(viewerCountry);
}

export type ViewerPriceContext = {
  currency: string;
  viewerCountry: string | null;
  pricing: PricingConfig;
  rates: UsdRates;
};

/** Reads once per request what is needed to show prices in the viewer's own currency. */
export async function viewerPriceContext(
  fs: Firestore,
  uid: string | null | undefined,
  viewerCountry: string | null | undefined,
): Promise<ViewerPriceContext> {
  const [currency, pricing] = await Promise.all([
    viewerCurrencyFor(fs, uid, viewerCountry),
    getPricingConfig(fs),
  ]);
  return {
    currency,
    viewerCountry: viewerCountry || null,
    pricing,
    rates: await priceRates(pricing),
  };
}

/** A title's or channel's per-minute price as this viewer will be charged it. */
export function displayPrice(
  ctx: ViewerPriceContext,
  input: {
    asset?: Record<string, unknown> | null;
    channel?: Record<string, unknown> | null;
    assetId?: string;
    channelId?: string;
  },
): { currency: string; ratePerMinuteMinor: number; convertedFrom: string | null } {
  const result = viewerRateMinor({
    asset: input.asset ?? null,
    channel: input.channel ?? null,
    pricing: ctx.pricing,
    assetId: input.assetId ?? "",
    channelId: input.channelId ?? "",
    currency: ctx.currency,
    viewerCountry: ctx.viewerCountry,
    rates: ctx.rates,
  });
  return {
    currency: ctx.currency,
    ratePerMinuteMinor: result?.rateMinor ?? 0,
    convertedFrom: result?.convertedFrom ?? null,
  };
}

/** Minor units → major units string, for "per minute" labels. */
function majorString(amountMinor: number, currency: string): string {
  const digits = minorUnitDigits(currency);
  return String(Number((amountMinor / 10 ** digits).toFixed(8)));
}

/** `pricePerMinute` (major units) and `priceCurrency` for a channel card, in the viewer's currency. */
export function channelPriceLabel(
  ctx: ViewerPriceContext,
  channel: Record<string, unknown> & { __id?: string },
): { pricePerMinute?: string; priceCurrency?: string } {
  if (!(Number(channel["ratePerMinuteMinor"] ?? 0) > 0) && !channel["ratePerMinuteByCurrency"])
    return {};
  const shown = displayPrice(ctx, { channel, channelId: channel.__id ?? "" });
  if (!(shown.ratePerMinuteMinor > 0)) return {};
  return {
    pricePerMinute: majorString(shown.ratePerMinuteMinor, shown.currency),
    priceCurrency: shown.currency,
  };
}
