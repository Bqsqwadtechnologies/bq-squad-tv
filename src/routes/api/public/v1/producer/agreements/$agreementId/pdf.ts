import { createFileRoute } from "@tanstack/react-router";
import { ApiError, Firestore } from "@/lib/server/firebase-admin";
import { errorBody, requireUser } from "@/lib/server/api";
import { agreementPdf, canReviewAgreements, type AgreementRecord } from "@/lib/server/agreements";

/**
 * Signed agreement as a PDF. The producer who signed it, or a Zillionaire reviewer
 * (content or moderation), can download it.
 */
export const Route = createFileRoute("/api/public/v1/producer/agreements/$agreementId/pdf")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          if (!/^agr_[a-f0-9]{32}$/.test(params.agreementId)) {
            throw new ApiError(400, "AGREEMENT_ID_INVALID", "The agreement is invalid.");
          }
          const user = await requireUser(request);
          const fs = await Firestore.create();
          const record = (await fs.getDoc(
            `producerAgreements/${params.agreementId}`,
          )) as AgreementRecord | null;
          if (!record) throw new ApiError(404, "AGREEMENT_NOT_FOUND", "Agreement not found.");
          if (record.uid !== user.uid && !(await canReviewAgreements(fs, user))) {
            throw new ApiError(404, "AGREEMENT_NOT_FOUND", "Agreement not found.");
          }
          const bytes = agreementPdf(record);
          return new Response(
            bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength,
            ) as ArrayBuffer,
            {
              headers: {
                "content-type": "application/pdf",
                "content-disposition": `attachment; filename="BQ-SQWAD-TV-${record.type === "master" ? "Master-Licence" : "Movie-Addendum"}-${record.agreementId}.pdf"`,
                "cache-control": "private, no-store",
              },
            },
          );
        } catch (error) {
          return errorBody(error);
        }
      },
    },
  },
});
