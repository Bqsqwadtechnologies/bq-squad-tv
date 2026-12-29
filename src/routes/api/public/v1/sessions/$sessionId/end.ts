import { sessionPayerUid } from "@/lib/server/watch-party";
import { createFileRoute } from "@tanstack/react-router";
import { resolveSessionViewer, withoutGuestWalletWrites } from "@/lib/server/guest-viewer";
import {
  ApiError,
  Firestore,
  encodeFields,
  type FirestoreWrite,
} from "@/lib/server/firebase-admin";
import { errorBody } from "@/lib/server/api";
import { readPerMinuteRate } from "@/lib/server/pricing";
import { releaseSessionLease } from "@/lib/server/session-limits";
import { sessionSpendableBalance, settleSessionHold } from "@/lib/server/session-holds";
import { releaseExpectedStorageEgress } from "@/lib/server/storage/expected-egress";
import {
  incrementalSessionCharge,
  maxAffordableSeconds,
  splitRevenueMinor,
  requireSessionOwned,
  safeAddMinor,
  toSessionSnapshot,
} from "../-shared";

function integer(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : fallback;
}

export const Route = createFileRoute("/api/public/v1/sessions/$sessionId/end")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const sessionId = params.sessionId;
          if (!/^[A-Za-z0-9_-]{1,100}$/.test(sessionId)) {
            throw new ApiError(400, "INVALID_REQUEST", "Invalid session id.");
          }
          const fs = await Firestore.create();
          const viewer = await resolveSessionViewer(request, fs, sessionId);
          const user = { uid: viewer.uid };
          const guestWalletDocs = [
            fs.docName("wallets/" + viewer.uid),
            fs.docName("walletHolds/" + sessionId),
          ];
          const now = new Date();
          const nowIso = now.toISOString();
          const sessionPath = "sessions/" + sessionId;
          const holdPath = "walletHolds/" + sessionId;
          const initialSession = requireSessionOwned(
            await fs.getDoc(sessionPath),
            sessionId,
            user.uid,
          );
          // The last viewing interval goes on the same wallet that paid for the stream.
          const billUid = sessionPayerUid(initialSession, user.uid);
          const walletPath = "wallets/" + billUid;
          const producerUid =
            typeof initialSession["producerUid"] === "string"
              ? (initialSession["producerUid"] as string)
              : null;
          const producerPath = producerUid ? "producers/" + producerUid : null;
          const activeSessionsPath = "activeSessions/" + user.uid;
          const readPaths = [
            sessionPath,
            walletPath,
            activeSessionsPath,
            holdPath,
            ...(producerPath ? [producerPath] : []),
          ];

          const snapshot = await fs.transact(readPaths, (docs) => {
            const session = requireSessionOwned(docs[0] ?? null, sessionId, user.uid);
            const wallet = docs[1] ?? {};
            const activeSessionDoc = docs[2] ?? {};
            const walletHold = docs[3] ?? {};
            const producer = producerPath ? docs[4] : null;
            const balance = integer(wallet["balanceMinor"]);
            const heldBalance = integer(wallet["heldBalanceMinor"]);
            const ownHold =
              walletHold["uid"] === user.uid && walletHold["sessionId"] === sessionId
                ? integer(walletHold["amountMinor"])
                : 0;
            if (session["active"] !== true) {
              if (ownHold <= 0)
                return { result: toSessionSnapshot(sessionId, session, balance, null), writes: [] };
              const releasedHold = settleSessionHold({
                balanceMinor: balance,
                heldBalanceMinor: heldBalance,
                ownHoldMinor: ownHold,
                chargeMinor: 0,
                targetHoldMinor: 0,
                keepActive: false,
              });
              return {
                result: toSessionSnapshot(sessionId, session, balance, null),
                writes: withoutGuestWalletWrites(
                  [
                    {
                      update: {
                        name: fs.docName(walletPath),
                        fields: encodeFields({
                          heldBalanceMinor: releasedHold.heldBalanceMinor,
                          updatedAt: nowIso,
                        }),
                      },
                      updateMask: { fieldPaths: ["heldBalanceMinor", "updatedAt"] },
                    },
                    {
                      update: {
                        name: fs.docName(sessionPath),
                        fields: encodeFields({ walletHoldMinor: 0, updatedAt: nowIso }),
                      },
                      updateMask: { fieldPaths: ["walletHoldMinor", "updatedAt"] },
                    },
                    {
                      update: {
                        name: fs.docName(holdPath),
                        fields: encodeFields({
                          amountMinor: 0,
                          status: "released",
                          expiresAt: null,
                          updatedAt: nowIso,
                        }),
                      },
                      updateMask: {
                        fieldPaths: ["amountMinor", "status", "expiresAt", "updatedAt"],
                      },
                      ...(docs[3] ? {} : { currentDocument: { exists: false } }),
                    },
                  ],
                  viewer.guest,
                  guestWalletDocs,
                ),
              };
            }
            if (producerPath && !producer) {
              throw new ApiError(
                503,
                "PRODUCER_ACCOUNT_MISSING",
                "The channel producer account is not available for settlement.",
              );
            }
            if (session["producerUid"] !== producerUid) {
              throw new ApiError(
                409,
                "SESSION_CHANGED",
                "The session changed while settlement was being processed.",
              );
            }
            const currency =
              typeof session["currency"] === "string"
                ? (session["currency"] as string)
                : typeof wallet["currency"] === "string"
                  ? (wallet["currency"] as string)
                  : "NGN";
            if (typeof wallet["currency"] === "string" && wallet["currency"] !== currency) {
              throw new ApiError(
                409,
                "WALLET_CURRENCY_MISMATCH",
                "The wallet currency changed during this playback session.",
              );
            }
            // The final interval has no second player sample to corroborate progress.
            // Do not charge it; only completed heartbeat intervals are billable.
            const rate = readPerMinuteRate(session["ratePerMinuteMinor"]);
            const previouslyBilledSeconds = integer(session["billedSeconds"]);
            const today = nowIso.slice(0, 10);
            const spentToday =
              wallet["spentDate"] === today ? integer(wallet["spentTodayMinor"]) : 0;
            const dailyLimit = Object.prototype.hasOwnProperty.call(session, "dailySpendLimitMinor")
              ? session["dailySpendLimitMinor"]
              : wallet["dailySpendLimitMinor"];
            const dailyRemaining =
              typeof dailyLimit === "number" && Number.isSafeInteger(dailyLimit)
                ? Math.max(0, dailyLimit - spentToday)
                : Number.MAX_SAFE_INTEGER;
            const spendableBalance = sessionSpendableBalance(balance, heldBalance, ownHold);
            const affordableSeconds = maxAffordableSeconds(
              previouslyBilledSeconds,
              0,
              rate,
              Math.min(spendableBalance, dailyRemaining),
            );
            const charge = incrementalSessionCharge(
              previouslyBilledSeconds,
              affordableSeconds,
              rate,
            );
            const newBalance = balance - charge.chargeMinor;
            const releasedHold = settleSessionHold({
              balanceMinor: balance,
              heldBalanceMinor: heldBalance,
              ownHoldMinor: ownHold,
              chargeMinor: charge.chargeMinor,
              targetHoldMinor: 0,
              keepActive: false,
            });
            const newSession = {
              billedSeconds: charge.billedSeconds,
              sessionTotalMinor: safeAddMinor(
                integer(session["sessionTotalMinor"]),
                charge.chargeMinor,
              ),
              walletHoldMinor: 0,
              active: false,
              endedAt: nowIso,
              endReason: "USER_ENDED",
            };
            const liveSessions = releaseSessionLease(
              activeSessionDoc["sessions"],
              sessionId,
              now.getTime(),
            );

            const writes: FirestoreWrite[] = [
              {
                update: {
                  name: fs.docName(holdPath),
                  fields: encodeFields({
                    amountMinor: 0,
                    status: "released",
                    expiresAt: null,
                    updatedAt: nowIso,
                  }),
                },
                updateMask: { fieldPaths: ["amountMinor", "status", "expiresAt", "updatedAt"] },
                ...(docs[3] ? {} : { currentDocument: { exists: false } }),
              },
              {
                update: { name: fs.docName(sessionPath), fields: encodeFields(newSession) },
                updateMask: { fieldPaths: Object.keys(newSession) },
              },
              {
                update: {
                  name: fs.docName(walletPath),
                  fields: encodeFields({
                    balanceMinor: newBalance,
                    heldBalanceMinor: releasedHold.heldBalanceMinor,
                    spentDate: today,
                    spentTodayMinor: safeAddMinor(spentToday, charge.chargeMinor),
                    currency,
                    updatedAt: nowIso,
                  }),
                },
                updateMask: {
                  fieldPaths: [
                    "balanceMinor",
                    "heldBalanceMinor",
                    "spentDate",
                    "spentTodayMinor",
                    "currency",
                    "updatedAt",
                  ],
                },
              },
              {
                update: {
                  name: fs.docName(activeSessionsPath),
                  fields: encodeFields({ sessions: liveSessions, updatedAt: nowIso }),
                },
                updateMask: { fieldPaths: ["sessions", "updatedAt"] },
              },
            ];
            if (charge.chargeMinor > 0) {
              writes.push({
                update: {
                  name: fs.docName("ledger/" + crypto.randomUUID()),
                  fields: encodeFields({
                    uid: billUid,
                    ...(billUid !== user.uid ? { paidForUid: user.uid } : {}),
                    sessionId,
                    kind: "watch_charge",
                    description: "Channel viewing",
                    amountMinor: -charge.chargeMinor,
                    currency,
                    createdAt: nowIso,
                    idempotencyKey: sessionId + ":end",
                  }),
                },
                currentDocument: { exists: false },
              });
            }
            const shareBps =
              producerPath && producer
                ? Math.min(10_000, Math.max(0, integer(session["producerShareBps"])))
                : 0;
            const revenueSplit = splitRevenueMinor(charge.chargeMinor, shareBps);
            const platformShare = revenueSplit.platformMinor;
            if (platformShare > 0) {
              writes.push({
                update: {
                  name: fs.docName("ledger/" + crypto.randomUUID()),
                  fields: encodeFields({
                    uid: "platform",
                    sessionId,
                    kind: "platform_earning",
                    channelId:
                      typeof session["channelId"] === "string" ? session["channelId"] : null,
                    contentAssetId:
                      typeof session["contentAssetId"] === "string"
                        ? session["contentAssetId"]
                        : null,
                    description: "Platform share of channel viewing",
                    amountMinor: platformShare,
                    currency,
                    createdAt: nowIso,
                    idempotencyKey: sessionId + ":end:platform",
                  }),
                },
                currentDocument: { exists: false },
              });
            }
            if (producerPath && producer && charge.chargeMinor > 0) {
              const producerShare = revenueSplit.producerMinor;
              if (producerShare > 0) {
                const currentBalances =
                  producer["earningsBalanceByCurrency"] &&
                  typeof producer["earningsBalanceByCurrency"] === "object"
                    ? (producer["earningsBalanceByCurrency"] as Record<string, unknown>)
                    : {};
                const currentLifetime =
                  producer["earningsLifetimeByCurrency"] &&
                  typeof producer["earningsLifetimeByCurrency"] === "object"
                    ? (producer["earningsLifetimeByCurrency"] as Record<string, unknown>)
                    : {};
                const currentCurrencyBalance =
                  typeof currentBalances[currency] === "number"
                    ? integer(currentBalances[currency])
                    : currency === "NGN"
                      ? integer(producer["earningsBalanceMinor"])
                      : 0;
                const currentCurrencyLifetime =
                  typeof currentLifetime[currency] === "number"
                    ? integer(currentLifetime[currency])
                    : currency === "NGN"
                      ? integer(producer["earningsLifetimeMinor"])
                      : 0;
                const nextBalances = {
                  ...currentBalances,
                  [currency]: safeAddMinor(currentCurrencyBalance, producerShare),
                };
                const nextLifetime = {
                  ...currentLifetime,
                  [currency]: safeAddMinor(currentCurrencyLifetime, producerShare),
                };
                const producerEarningsFields: Record<string, unknown> = {
                  earningsBalanceByCurrency: nextBalances,
                  earningsLifetimeByCurrency: nextLifetime,
                  updatedAt: nowIso,
                  ...(currency === "NGN"
                    ? {
                        earningsBalanceMinor: nextBalances["NGN"],
                        earningsLifetimeMinor: nextLifetime["NGN"],
                      }
                    : {}),
                };
                writes.push({
                  update: {
                    name: fs.docName(producerPath),
                    fields: encodeFields(producerEarningsFields),
                  },
                  updateMask: { fieldPaths: Object.keys(producerEarningsFields) },
                });
                writes.push({
                  update: {
                    name: fs.docName("ledger/" + crypto.randomUUID()),
                    fields: encodeFields({
                      uid: producerUid,
                      sessionId,
                      kind: "producer_earning",
                      channelId:
                        typeof session["channelId"] === "string" ? session["channelId"] : null,
                      contentAssetId:
                        typeof session["contentAssetId"] === "string"
                          ? session["contentAssetId"]
                          : null,
                      description: "Channel viewing revenue",
                      amountMinor: producerShare,
                      currency,
                      createdAt: nowIso,
                      idempotencyKey: sessionId + ":end:producer",
                    }),
                  },
                  currentDocument: { exists: false },
                });
              }
            }
            return {
              result: toSessionSnapshot(sessionId, { ...session, ...newSession }, newBalance, null),
              writes: withoutGuestWalletWrites(writes, viewer.guest, guestWalletDocs),
            };
          });
          await releaseExpectedStorageEgress(fs, sessionId).catch(() => undefined);
          return Response.json(snapshot);
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
