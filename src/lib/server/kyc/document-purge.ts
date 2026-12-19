/**
 * Deletes KYC document files 30 days after a person has reviewed them.
 *
 * Only the uploaded files (ID photos, selfies, certificates) are removed. The decision itself,
 * who made it, when, and the masked details stay in the audit log and review history, which the
 * law requires us to keep (see ./retention.ts). Nobody can open the original files afterwards.
 *
 * Due files are removed whenever an owner records a KYC decision or opens the KYC queue, so
 * this needs no separate scheduled job.
 */
import type { Firestore } from "@/lib/server/firebase-admin";
import { writeAuditLog } from "@/lib/server/audit";

export const KYC_DOCUMENT_KEEP_DAYS = 30;
const QUEUE = "kycDocumentPurgeQueue";
const BUCKET = "bq-sqwad-source-media";

/** Called right after an approve or reject decision. */
export async function scheduleKycDocumentPurge(
  fs: Firestore,
  uid: string,
  paths: string[],
  decidedAt = new Date(),
): Promise<string> {
  const deleteAfter = new Date(decidedAt.getTime() + KYC_DOCUMENT_KEEP_DAYS * 86_400_000);
  await fs.setDoc(QUEUE + "/" + uid, {
    uid,
    paths: paths.filter((p) => p.startsWith("producer-verification/" + uid + "/")),
    decidedAt: decidedAt.toISOString(),
    deleteAfter: deleteAfter.toISOString(),
  });
  return deleteAfter.toISOString();
}

/** A new submission replaces the old schedule; the new files wait for their own decision. */
export async function cancelKycDocumentPurge(fs: Firestore, uid: string): Promise<void> {
  await fs.deleteDoc(QUEUE + "/" + uid).catch(() => undefined);
}

export async function purgeDueKycDocuments(
  fs: Firestore,
  now = new Date(),
  limit = 10,
): Promise<{ checked: number; purged: number; failed: number }> {
  const due = await fs.query(QUEUE, {
    filters: [{ field: "deleteAfter", op: "LESS_THAN", value: now.toISOString() }],
    orderByField: "deleteAfter",
    limit,
  });
  if (due.length === 0) return { checked: 0, purged: 0, failed: 0 };
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  let purged = 0;
  let failed = 0;
  for (const row of due) {
    const uid = String(row["uid"] ?? row.__id);
    const paths = Array.isArray(row["paths"])
      ? row["paths"].filter((p): p is string => typeof p === "string")
      : [];
    try {
      if (paths.length > 0) {
        const { error } = await supabaseAdmin.storage.from(BUCKET).remove(paths);
        if (error) throw new Error(error.message);
      }
      const producer = await fs.getDoc("producers/" + uid).catch(() => null);
      if (producer) {
        const current = Array.isArray(producer["evidencePaths"]) ? producer["evidencePaths"] : [];
        // Only clear the paths we deleted; a newer submission keeps its own files.
        await fs.patchDoc("producers/" + uid, {
          evidencePaths: current.filter((p) => !paths.includes(String(p))),
          evidenceFilesDeletedAt: now.toISOString(),
        });
      }
      const profile = await fs.getDoc("kycProfiles/" + uid).catch(() => null);
      if (profile) {
        const vault = (profile["documentVaultPaths"] ?? {}) as Record<string, unknown>;
        const kept = Object.fromEntries(
          Object.entries(vault).filter(([, p]) => !paths.includes(String(p))),
        );
        await fs.patchDoc("kycProfiles/" + uid, {
          documentVaultPaths: kept,
          ...(paths.includes(String(profile["faceCaptureVaultPath"] ?? ""))
            ? { faceCaptureVaultPath: null }
            : {}),
          documentFilesDeletedAt: now.toISOString(),
        });
      }
      await fs.deleteDoc(QUEUE + "/" + row.__id);
      await writeAuditLog(fs, {
        actorUid: "system:kyc-retention",
        action: "kyc.documents_deleted",
        targetType: "producer",
        targetId: uid,
        reason: `KYC document files deleted ${KYC_DOCUMENT_KEEP_DAYS} days after review`,
        metadata: { fileCount: paths.length },
      }).catch(() => undefined);
      purged += 1;
    } catch (error) {
      failed += 1;
      console.warn("[KYC] document purge failed", uid, String(error).slice(0, 160));
    }
  }
  return { checked: due.length, purged, failed };
}
