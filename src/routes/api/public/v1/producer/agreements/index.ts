import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, parseBody, requireUser } from "@/lib/server/api";
import { requirePlatformRole } from "@/lib/server/roles";
import { writeAuditLog } from "@/lib/server/audit";
import {
  MASTER_AGREEMENT_VERSION,
  allowedSignatureNames,
  getAgreementParty,
  getAgreementTerms,
  getCurrentMasterAgreement,
  isCurrentMaster,
  linkAgreementToAsset,
  listAgreements,
  resolveTitleAgreement,
  signMasterAgreement,
  signMovieAddendum,
  type AgreementRecord,
} from "@/lib/server/agreements";
import { buildMasterAgreement } from "@/lib/agreements/producer-agreement";

const signName = z.string().trim().min(2, "Type your full legal name to sign.").max(150);
const accept = z.literal(true, {
  errorMap: () => ({ message: "Tick the box to confirm you have read and agree." }),
});

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sign_master"), typedName: signName, accept }),
  z.object({
    action: z.literal("sign_addendum"),
    typedName: signName,
    accept,
    titleName: z.string().trim().min(2).max(150),
    rightsHolder: z.string().trim().min(2).max(150),
    territories: z.string().trim().max(500).default(""),
    licencePeriod: z.string().trim().max(200).default(""),
    specialTerms: z.string().trim().max(3000).default(""),
  }),
  z.object({
    action: z.literal("attach"),
    assetId: z.string().regex(/^[A-Za-z0-9_-]{3,120}$/),
    agreementId: z
      .string()
      .regex(/^agr_[a-f0-9]{32}$/)
      .optional()
      .nullable(),
  }),
]);

function summary(record: AgreementRecord) {
  return {
    agreementId: record.agreementId,
    type: record.type,
    title: record.document?.title ?? "Agreement",
    version: record.version,
    signedName: record.signedName,
    signedAt: record.signedAt,
    textHash: record.textHash,
    isCurrent: record.type === "master" ? record.version === MASTER_AGREEMENT_VERSION : true,
    titleName: record.addendum?.titleName ?? null,
    assetCount: Array.isArray(record.assetIds) ? record.assetIds.length : 0,
  };
}

/**
 * Producer agreements.
 * GET  — the producer's agreement filled from verified KYC, their signed agreements and
 *        any of their titles that have no agreement attached yet.
 * POST — sign the master agreement, sign a movie addendum, or attach an agreement to a title.
 */
export const Route = createFileRoute("/api/public/v1/producer/agreements/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requirePlatformRole(fs, user, "producer");

          let party = null;
          let kycMessage: string | null = null;
          try {
            party = await getAgreementParty(fs, user);
          } catch (error) {
            if (error instanceof ApiError) kycMessage = error.message;
            else throw error;
          }
          const [master, records, assets, terms] = await Promise.all([
            getCurrentMasterAgreement(fs, user.uid),
            listAgreements(fs, user.uid),
            fs
              .query("contentAssets", {
                filters: [{ field: "ownerUid", op: "EQUAL", value: user.uid }],
                limit: 300,
              })
              .catch(() => []),
            getAgreementTerms(fs),
          ]);
          const preview = party ? buildMasterAgreement(party, terms) : null;
          const titlesWithoutAgreement = assets
            .filter(
              (a) =>
                a["status"] !== "deleted" &&
                !a["removedAt"] &&
                !(a["agreement"] && typeof a["agreement"] === "object"),
            )
            .map((a) => ({
              assetId: a.__id,
              title: typeof a["title"] === "string" ? a["title"] : "Untitled",
              status: typeof a["status"] === "string" ? a["status"] : "unknown",
            }));

          return Response.json(
            {
              kycApproved: Boolean(party),
              kycMessage,
              currentVersion: MASTER_AGREEMENT_VERSION,
              masterSigned: isCurrentMaster(master),
              master: master ? summary(master) : null,
              needsNewVersion: Boolean(master && !isCurrentMaster(master)),
              preview,
              signatureNames: party ? allowedSignatureNames(party) : [],
              partyKind: party?.kind ?? null,
              agreements: records.map(summary),
              titlesWithoutAgreement,
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const user = await requireUser(request);
          const fs = await Firestore.create();
          await requirePlatformRole(fs, user, "producer");
          const body = await parseBody(request, actionSchema);

          if (body.action === "sign_master") {
            const record = await signMasterAgreement(fs, user, body.typedName, request);
            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "producer.agreement_signed",
              targetType: "producerAgreement",
              targetId: record.agreementId,
              reason: "Producer signed the Master Licence Agreement",
              metadata: { version: record.version, textHash: record.textHash },
            }).catch(() => undefined);
            return Response.json({ success: true, agreement: summary(record) }, { status: 201 });
          }

          if (body.action === "sign_addendum") {
            const record = await signMovieAddendum(
              fs,
              user,
              body.typedName,
              {
                titleName: body.titleName,
                rightsHolder: body.rightsHolder,
                territories: body.territories,
                licencePeriod: body.licencePeriod,
                specialTerms: body.specialTerms,
              },
              request,
            );
            await writeAuditLog(fs, {
              actorUid: user.uid,
              action: "producer.agreement_signed",
              targetType: "producerAgreement",
              targetId: record.agreementId,
              reason: `Producer signed a Movie Licence Addendum for "${body.titleName}"`,
              metadata: { version: record.version, textHash: record.textHash },
            }).catch(() => undefined);
            return Response.json({ success: true, agreement: summary(record) }, { status: 201 });
          }

          // attach
          const asset = await fs.getDoc(`contentAssets/${body.assetId}`);
          if (!asset || asset["ownerUid"] !== user.uid) {
            throw new ApiError(404, "TITLE_NOT_FOUND", "This title was not found.");
          }
          const { ref, record } = await resolveTitleAgreement(fs, user.uid, body.agreementId);
          await fs.patchDoc(`contentAssets/${body.assetId}`, {
            agreement: ref,
            updatedAt: new Date().toISOString(),
          });
          await linkAgreementToAsset(fs, record, body.assetId);
          await writeAuditLog(fs, {
            actorUid: user.uid,
            action: "producer.agreement_attached",
            targetType: "contentAsset",
            targetId: body.assetId,
            reason: "Producer attached an agreement to a title",
            metadata: { agreementId: ref.agreementId, type: ref.type },
          }).catch(() => undefined);
          return Response.json({ success: true, agreement: ref });
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
