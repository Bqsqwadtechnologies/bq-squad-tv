import { type Firestore } from "@/lib/server/firebase-admin";
import { getWallet } from "@/lib/server/api";
import { accountCurrencyForCountry, accountView } from "@/lib/server/ads-account";
import { currencyForCountry } from "@/lib/server/currency";
import { viewerCountryFor } from "@/lib/server/residency";
import {
  AD_ACCOUNTS,
  AD_PRICES_DOC,
  minDepositMinor,
  ratesFor,
  readPriceConfig,
} from "@/lib/server/self-serve-ads";

/** Everything the advertiser screens need: prices, their country and currency, their ads account. */
export async function advertiserContext(fs: Firestore, uid: string, request: Request) {
  const [rawPrices, accountDoc, country, wallet] = await Promise.all([
    fs.getDoc(AD_PRICES_DOC),
    fs.getDoc(`${AD_ACCOUNTS}/${uid}`),
    viewerCountryFor(fs, uid, request),
    getWallet(fs, uid).catch(() => null),
  ]);
  const prices = readPriceConfig(rawPrices);
  const account = accountView(uid, accountDoc);
  // Ads are priced and charged in the person's own currency: their ads account's once it
  // exists, otherwise the currency of their viewer wallet, otherwise their country's.
  const walletCurrency =
    typeof wallet?.currency === "string" && /^[A-Z]{3}$/.test(wallet.currency)
      ? wallet.currency
      : null;
  const currency =
    account?.currency ?? walletCurrency ?? accountCurrencyForCountry(country || "");
  let minDeposit: number | null = null;
  try {
    const rates = await ratesFor(fs, ["USD", currency]);
    minDeposit = minDepositMinor(prices, currency, rates);
  } catch {
    minDeposit = null;
  }
  return {
    prices,
    account,
    accountDoc,
    country: country || "",
    localCurrency: country ? currencyForCountry(country) : currency,
    currency,
    minDepositMinor: minDeposit,
  };
}
