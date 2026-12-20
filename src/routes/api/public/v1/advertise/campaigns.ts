import { createFileRoute } from "@tanstack/react-router";
import { ApiError, encodeFields, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, getWallet, parseBody, requireUser } from "@/lib/server/api";
import { enforceRateLimit } from "@/lib/server/rate-limit";
import {
  AD_PRICES_DOC,
  budgetHoldMinor,
  lockCampaignPrices,
  NIGERIA,
  publicCampaignView,
  readPriceConfig,
} from "@/lib/server/self-serve-ads";
import { campaignInputSchema } from "./-campaign-input";

const BANNER_PLACEMENTS = ["home_banner", "web_banner"];
const VIDEO_PLACEMENTS = ["pre_roll", "mid_roll", "half_time", "between_segments"];

export const Route = createFileRoute("/api/public/v1/advertise/campaigns")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const rows = await fs.query("adCampaigns", {
            filters: [{ field: "advertiserUid", op: "EQUAL", value: user.uid }],
            limit: 200,
          });
          const campaigns = rows
            .filter((row) => row["selfServe"] === true)
            .map(publicCampaignView)
            .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
          const wallet = await getWallet(fs, user.uid);
          return Response.json({
            campaigns,
            wallet: { balanceMinor: wallet.balanceMinor, currency: wallet.currency },
          });
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          if (!user.emailVerified) {
            throw new ApiError(403, "EMAIL_NOT_VERIFIED", "Verify your email before placing ads.");
          }
          const body = await parseBody(request, campaignInputSchema);
          const fs = await Firestore.create();
          await enforceRateLimit(fs, "advertise-create:" + user.uid, { limit: 10, windowMs: 3_600_000 });
          const prices = readPriceConfig(await fs.getDoc(AD_PRICES_DOC));
          if (body.viewsTarget < prices.minViews) {
            throw new ApiError(
              400,
              "AD_VIEWS_TOO_LOW",
              `The smallest campaign is ${prices.minViews.toLocaleString()} views.`,
            );
          }
          const targets = [...new Set(body.targetCountries)];
          const hasArcon = !!body.arconCertificateUrl;
          if (targets.includes(NIGERIA) && !hasArcon) {
            throw new ApiError(
              400,
              "ARCON_CERTIFICATE_REQUIRED",
              "Ads shown in Nigeria need an ARCON approval certificate. Add the certificate link, or remove Nigeria from your countries.",
            );
          }
          // Worldwide ads without an ARCON certificate never show in Nigeria.
          const excluded = targets.length === 0 && !hasArcon ? [NIGERIA] : [];

          const wallet = await getWallet(fs, user.uid);
          const locked = await lockCampaignPrices(fs, prices, body.format, targets, wallet.currency);
          if (excluded.length) delete locked.perCountryMicro[NIGERIA];
          const holdMinor = budgetHoldMinor(locked, body.viewsTarget);
          if (holdMinor <= 0) {
            throw new ApiError(400, "AD_PRICE_MISSING", "Prices for these countries are not set yet.");
          }

          const id = "ss_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20);
          const now = new Date().toISOString();
          const walletPath = `wallets/${user.uid}`;
          await fs.transact([walletPath], async ([walletDoc]) => {
            const balance = typeof walletDoc?.["balanceMinor"] === "number" ? walletDoc["balanceMinor"] : 0;
            if (balance < holdMinor) {
              throw new ApiError(
                402,
                "INSUFFICIENT_FUNDS",
                "Your wallet balance is too low for this campaign. Top up your wallet and try again.",
              );
            }
            const campaign = {
              selfServe: true,
              campaignId: id,
              title: body.title,
              advertiserName: body.advertiserName,
              advertiserUid: user.uid,
              advertiserEmail: user.email ?? null,
              format: body.format,
              category: body.category,
              ageRating: "G",
              adultOnly: false,
              creativeUrl: body.creativeUrl,
              videoUrl: body.format === "video" ? (body.videoUrl ?? null) : null,
              durationSeconds: body.durationSeconds,
              skipAfterSeconds: 5,
              clickUrl: body.clickUrl,
              privacyPolicyUrl: body.privacyPolicyUrl,
              termsUrl: body.termsUrl,
              arconCertificateUrl: body.arconCertificateUrl ?? null,
              territoryCodes: targets,
              excludedTerritoryCodes: excluded,
              platforms: body.platforms,
              placements: body.format === "video" ? VIDEO_PLACEMENTS : BANNER_PLACEMENTS,
              status: "PENDING_REVIEW",
              viewsTarget: body.viewsTarget,
              chargedViews: 0,
              impressions: 0,
              clicks: 0,
              viewsByCountry: {},
              clicksByCountry: {},
              spentByCountryMicro: {},
              spentMicro: 0,
              currency: wallet.currency,
              budgetHeldMinor: holdMinor,
              refundedMinor: 0,
              lockedPrices: locked,
              createdAt: now,
              updatedAt: now,
            };
            return {
              result: null,
              writes: [
                {
                  update: { name: fs.docName(`adCampaigns/${id}`), fields: encodeFields(campaign) },
                  currentDocument: { exists: false },
                },
                {
                  transform: {
                    document: fs.docName(walletPath),
                    fieldTransforms: [
                      { fieldPath: "balanceMinor", increment: { integerValue: String(-holdMinor) } },
                    ],
                  },
                },
                {
                  update: {
                    name: fs.docName(`ledger/adhold_${id}`),
                    fields: encodeFields({
                      uid: user.uid,
                      kind: "ad_budget_hold",
                      description: `Ad budget held — ${body.title}`,
                      amountMinor: -holdMinor,
                      currency: wallet.currency,
                      campaignId: id,
                      createdAt: now,
                    }),
                  },
                  currentDocument: { exists: false },
                },
              ],
            };
          });
          const saved = await fs.getDoc(`adCampaigns/${id}`);
          return Response.json(
            { campaign: saved ? publicCampaignView({ ...saved, __id: id }) : { id } },
            { status: 201 },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
