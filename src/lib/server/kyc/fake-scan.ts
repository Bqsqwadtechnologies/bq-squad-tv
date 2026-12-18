import * as crypto from "node:crypto";
import type { Firestore } from "@/lib/server/firebase-admin";
import { writeAuditLog } from "@/lib/server/audit";
import { validateIdFormat } from "@/lib/kyc-country-rules";

/**
 * Free, built-in fake-document scan for KYC.
 *
 * Runs entirely on our own server: no AI model, no paid API, no API key and no Lovable credits.
 * It reads the uploaded files' bytes and metadata and looks for signs of a fake or reused
 * document. It cannot "see" a face or read text, so a person still makes the final approval;
 * only clear-cut problems are rejected automatically (and only when that setting is on).
 */

export type FakeScanSeverity = "reject" | "review";

export interface FakeScanFlag {
  code: string;
  severity: FakeScanSeverity;
  /** Plain-language explanation, shown to the reviewer and (for rejections) to the applicant. */
  message: string;
  document?: string;
}

export interface FakeScanDocumentReport {
  role: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  hasCameraMetadata: boolean;
  sha256: string;
}

export interface FakeScanResult {
  verdict: "clear" | "needs_review" | "likely_fake";
  flags: FakeScanFlag[];
  documents: FakeScanDocumentReport[];
  scannedAt: string;
  trigger: "submit" | "manual";
  scannedBy: string;
  autoRejected: boolean;
  engine: "bq-free-scan-v1";
  error?: string;
}

export interface FakeScanSettings {
  /** Scan every KYC submission automatically when it is sent. */
  autoScanOnSubmit: boolean;
  /** Reject automatically (and tell the applicant why) when the scan finds a clear-cut fake. */
  autoRejectLikelyFake: boolean;
  updatedAt?: string;
  updatedByUid?: string;
}

export const DEFAULT_FAKE_SCAN_SETTINGS: FakeScanSettings = {
  autoScanOnSubmit: true,
  autoRejectLikelyFake: true,
};

const SETTINGS_PATH = "kyc_settings/fake_scan";
const STORAGE_BUCKET = "bq-sqwad-source-media";
const MAX_SCAN_BYTES = 12 * 1024 * 1024;

export async function getFakeScanSettings(fs: Firestore): Promise<FakeScanSettings> {
  const doc = await fs.getDoc(SETTINGS_PATH).catch(() => null);
  return {
    autoScanOnSubmit:
      typeof doc?.["autoScanOnSubmit"] === "boolean"
        ? (doc["autoScanOnSubmit"] as boolean)
        : DEFAULT_FAKE_SCAN_SETTINGS.autoScanOnSubmit,
    autoRejectLikelyFake:
      typeof doc?.["autoRejectLikelyFake"] === "boolean"
        ? (doc["autoRejectLikelyFake"] as boolean)
        : DEFAULT_FAKE_SCAN_SETTINGS.autoRejectLikelyFake,
    ...(typeof doc?.["updatedAt"] === "string" ? { updatedAt: doc["updatedAt"] as string } : {}),
    ...(typeof doc?.["updatedByUid"] === "string"
      ? { updatedByUid: doc["updatedByUid"] as string }
      : {}),
  };
}

export async function updateFakeScanSettings(
  fs: Firestore,
  updates: Partial<Pick<FakeScanSettings, "autoScanOnSubmit" | "autoRejectLikelyFake">>,
  actor: { uid: string; email?: string },
): Promise<FakeScanSettings> {
  const current = await getFakeScanSettings(fs);
  const next: FakeScanSettings = {
    autoScanOnSubmit:
      typeof updates.autoScanOnSubmit === "boolean"
        ? updates.autoScanOnSubmit
        : current.autoScanOnSubmit,
    autoRejectLikelyFake:
      typeof updates.autoRejectLikelyFake === "boolean"
        ? updates.autoRejectLikelyFake
        : current.autoRejectLikelyFake,
    updatedAt: new Date().toISOString(),
    updatedByUid: actor.uid,
  };
  await fs.setDoc(SETTINGS_PATH, next as unknown as Record<string, unknown>);
  await writeAuditLog(fs, {
    action: "kyc.fake_scan_settings.updated",
    actorUid: actor.uid,
    targetType: "kyc_settings",
    targetId: "fake_scan",
    reason: "Fake-document scan settings changed",
    metadata: { before: current, after: next },
  }).catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// Pure byte analysis (no network) — exported for tests.
// ---------------------------------------------------------------------------

/** Professional editors / design tools. Their name inside an ID photo means it was edited. */
const EDITOR_SIGNATURES: Array<{ needle: string; name: string }> = [
  { needle: "photoshop", name: "Photoshop" },
  { needle: "photopea", name: "Photopea" },
  { needle: "gimp", name: "GIMP" },
  { needle: "canva", name: "Canva" },
  { needle: "picsart", name: "PicsArt" },
  { needle: "pixlr", name: "Pixlr" },
  { needle: "affinity photo", name: "Affinity Photo" },
  { needle: "paint.net", name: "Paint.NET" },
  { needle: "fotor", name: "Fotor" },
  { needle: "coreldraw", name: "CorelDRAW" },
  { needle: "inkscape", name: "Inkscape" },
];

/** AI image generators and the standard "made by AI" metadata tag. */
const AI_SIGNATURES: Array<{ needle: string; name: string }> = [
  { needle: "trainedalgorithmicmedia", name: "an AI image generator" },
  { needle: "midjourney", name: "Midjourney" },
  { needle: "dall-e", name: "DALL-E" },
  { needle: "stable diffusion", name: "Stable Diffusion" },
  { needle: "stablediffusion", name: "Stable Diffusion" },
  { needle: "adobe firefly", name: "Adobe Firefly" },
  { needle: "leonardo.ai", name: "Leonardo AI" },
  { needle: "ideogram", name: "Ideogram" },
];

/** Face-changing apps: a reason to reject a selfie. */
const FACE_FILTER_SIGNATURES: Array<{ needle: string; name: string }> = [
  { needle: "faceapp", name: "FaceApp" },
  { needle: "facetune", name: "Facetune" },
  { needle: "meitu", name: "Meitu" },
  { needle: "beautyplus", name: "BeautyPlus" },
  { needle: "reface", name: "Reface" },
];

/** Ordinary photo apps: worth a human look but not proof of a fake. */
const SOFT_EDITOR_SIGNATURES: Array<{ needle: string; name: string }> = [
  { needle: "snapseed", name: "Snapseed" },
  { needle: "lightroom", name: "Lightroom" },
  { needle: "vsco", name: "VSCO" },
  { needle: "remini", name: "Remini" },
  { needle: "microsoft word", name: "Microsoft Word" },
  { needle: "illustrator", name: "Illustrator" },
];

const SELFIE_ROLES = new Set(["face_capture", "selfie", "selfie_face", "selfie_liveness"]);

export function isSelfieRole(role: string): boolean {
  return SELFIE_ROLES.has(role) || /(^|_)(selfie|face)(_|$)/.test(role);
}

export function friendlyDocumentName(role: string): string {
  if (isSelfieRole(role)) return "selfie";
  if (role.includes("front")) return "ID card (front)";
  if (role.includes("back")) return "ID card (back)";
  if (role.includes("passport")) return "passport";
  if (role.includes("address") || role.includes("utility")) return "proof of address";
  if (role.includes("company") || role.includes("cac") || role.includes("registration"))
    return "company registration document";
  if (role.startsWith("evidence_doc_")) return `document ${role.replace("evidence_doc_", "")}`;
  if (/^[A-Za-z0-9_-]{20,}$/.test(role)) return "document";
  return role.replace(/[_-]+/g, " ");
}

export function detectMimeType(buf: Uint8Array): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    return "image/png";
  if (buf.length >= 12 && ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 12) === "WEBP")
    return "image/webp";
  if (buf.length >= 5 && ascii(buf, 0, 5) === "%PDF-") return "application/pdf";
  return null;
}

function ascii(buf: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < Math.min(end, buf.length); i += 1) out += String.fromCharCode(buf[i]!);
  return out;
}

export function readImageSize(
  buf: Uint8Array,
  mime: string,
): { width: number; height: number } | null {
  try {
    if (mime === "image/png" && buf.length >= 24) {
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      return { width: dv.getUint32(16), height: dv.getUint32(20) };
    }
    if (mime === "image/jpeg") {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i += 1;
          continue;
        }
        const marker = buf[i + 1]!;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const len = (buf[i + 2]! << 8) | buf[i + 3]!;
        const isSof =
          marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) {
          const height = (buf[i + 5]! << 8) | buf[i + 6]!;
          const width = (buf[i + 7]! << 8) | buf[i + 8]!;
          return { width, height };
        }
        if (marker === 0xda) break;
        i += 2 + len;
      }
      return null;
    }
    if (mime === "image/webp" && buf.length >= 30) {
      const chunk = ascii(buf, 12, 16);
      if (chunk === "VP8X") {
        const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
        const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
        return { width, height };
      }
      if (chunk === "VP8 ") {
        const width = (buf[26]! | (buf[27]! << 8)) & 0x3fff;
        const height = (buf[28]! | (buf[29]! << 8)) & 0x3fff;
        return { width, height };
      }
      if (chunk === "VP8L") {
        const b0 = buf[21]!;
        const b1 = buf[22]!;
        const b2 = buf[23]!;
        const b3 = buf[24]!;
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return { width, height };
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** Lower-cased text view of the file's metadata areas (start and end of the file). */
function metadataText(buf: Uint8Array): string {
  const head = buf.subarray(0, Math.min(buf.length, 256 * 1024));
  const tail = buf.length > 256 * 1024 ? buf.subarray(Math.max(0, buf.length - 64 * 1024)) : null;
  let text = "";
  const add = (part: Uint8Array) => {
    for (let i = 0; i < part.length; i += 1) {
      const c = part[i]!;
      text += c >= 32 && c < 127 ? String.fromCharCode(c) : " ";
    }
  };
  add(head);
  if (tail) add(tail);
  return text.toLowerCase();
}

function hasCameraExif(buf: Uint8Array, mime: string): boolean {
  if (mime !== "image/jpeg" && mime !== "image/webp" && mime !== "image/png") return false;
  const limit = Math.min(buf.length, 128 * 1024);
  for (let i = 0; i + 6 < limit; i += 1) {
    if (
      buf[i] === 0x45 &&
      buf[i + 1] === 0x78 &&
      buf[i + 2] === 0x69 &&
      buf[i + 3] === 0x66 &&
      buf[i + 4] === 0 &&
      buf[i + 5] === 0
    )
      return true;
  }
  return mime === "image/webp" && ascii(buf, 12, 16) === "VP8X" && (buf[20]! & 0x08) !== 0;
}

export function analyzeDocumentBytes(
  buf: Uint8Array,
  role: string,
  declaredMime?: string,
): { report: FakeScanDocumentReport; flags: FakeScanFlag[] } {
  const flags: FakeScanFlag[] = [];
  const name = friendlyDocumentName(role);
  const selfie = isSelfieRole(role);
  const detected = detectMimeType(buf);
  const mime = detected || declaredMime || "application/octet-stream";
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

  if (!detected) {
    flags.push({
      code: "NOT_A_REAL_IMAGE",
      severity: "reject",
      message: `Your ${name} is not a valid photo or PDF file. Please upload a JPG, PNG, WEBP or PDF.`,
      document: role,
    });
  } else if (declaredMime && declaredMime !== detected) {
    flags.push({
      code: "FILE_TYPE_DISGUISED",
      severity: "reject",
      message: `Your ${name} was renamed to look like a different kind of file. Please upload the original photo.`,
      document: role,
    });
  }

  const text = metadataText(buf);
  const isPdf = mime === "application/pdf";

  for (const sig of AI_SIGNATURES) {
    if (text.includes(sig.needle)) {
      flags.push({
        code: "AI_GENERATED",
        severity: "reject",
        message: `Your ${name} appears to have been made with ${sig.name}. Please upload a real photo of the real document.`,
        document: role,
      });
      break;
    }
  }

  for (const sig of EDITOR_SIGNATURES) {
    if (text.includes(sig.needle)) {
      flags.push({
        code: "EDITED_WITH_EDITOR",
        severity: "reject",
        message: `Your ${name} was edited in ${sig.name}. Please upload the original, unedited photo straight from your camera.`,
        document: role,
      });
      break;
    }
  }

  if (selfie) {
    for (const sig of FACE_FILTER_SIGNATURES) {
      if (text.includes(sig.needle)) {
        flags.push({
          code: "FACE_FILTER",
          severity: "reject",
          message: `Your selfie was changed with ${sig.name}. Please take a new selfie without filters.`,
          document: role,
        });
        break;
      }
    }
  }

  for (const sig of SOFT_EDITOR_SIGNATURES) {
    if (text.includes(sig.needle)) {
      flags.push({
        code: "TOUCHED_BY_PHOTO_APP",
        severity: "review",
        message: `The ${name} was saved by ${sig.name}. Check it closely for changes.`,
        document: role,
      });
      break;
    }
  }

  if (!isPdf && text.includes("screenshot")) {
    flags.push({
      code: "SCREENSHOT",
      severity: "review",
      message: `The ${name} looks like a screenshot rather than a photo of the real document.`,
      document: role,
    });
  }

  const size = isPdf ? null : readImageSize(buf, mime);
  const camera = hasCameraExif(buf, mime);

  if (size) {
    const shortSide = Math.min(size.width, size.height);
    if (shortSide > 0 && shortSide < 300) {
      flags.push({
        code: "TOO_SMALL_TO_READ",
        severity: "reject",
        message: `Your ${name} is too small or blurry to read (${size.width}×${size.height}). Please upload a clearer, full-size photo.`,
        document: role,
      });
    } else if (shortSide > 0 && shortSide < 600) {
      flags.push({
        code: "LOW_RESOLUTION",
        severity: "review",
        message: `The ${name} is low resolution (${size.width}×${size.height}); details may be hard to check.`,
        document: role,
      });
    }
    const pixels = size.width * size.height;
    if (mime === "image/jpeg" && pixels > 0 && buf.length / pixels < 0.02) {
      flags.push({
        code: "NEARLY_BLANK",
        severity: "review",
        message: `The ${name} has very little detail; it may be blank, very dark or heavily blurred.`,
        document: role,
      });
    }
  }

  if (!isPdf && !camera && mime === "image/png" && !selfie) {
    flags.push({
      code: "NO_CAMERA_DATA",
      severity: "review",
      message: `The ${name} has no camera information, so it was probably saved or exported rather than photographed.`,
      document: role,
    });
  }

  return {
    report: {
      role,
      mimeType: mime,
      sizeBytes: buf.length,
      ...(size ? { width: size.width, height: size.height } : {}),
      hasCameraMetadata: camera,
      sha256,
    },
    flags,
  };
}

/** Flags that compare the documents in one submission with each other. */
export function compareWithinSubmission(reports: FakeScanDocumentReport[]): FakeScanFlag[] {
  const flags: FakeScanFlag[] = [];
  const seen = new Map<string, string>();
  for (const r of reports) {
    const prev = seen.get(r.sha256);
    if (prev) {
      const selfieInvolved = isSelfieRole(prev) || isSelfieRole(r.role);
      flags.push({
        code: selfieInvolved ? "SELFIE_IS_ID_PHOTO" : "SAME_FILE_TWICE",
        severity: "reject",
        message: selfieInvolved
          ? "Your selfie is the same picture as one of your documents. Please take a real selfie with your camera."
          : `Your ${friendlyDocumentName(prev)} and ${friendlyDocumentName(r.role)} are the exact same file. Please upload each document separately.`,
        document: r.role,
      });
    } else {
      seen.set(r.sha256, r.role);
    }
  }
  return flags;
}

export function decideVerdict(flags: FakeScanFlag[]): FakeScanResult["verdict"] {
  if (flags.some((f) => f.severity === "reject")) return "likely_fake";
  if (flags.length > 0) return "needs_review";
  return "clear";
}

export function buildRejectionMessage(flags: FakeScanFlag[]): string {
  const reasons = Array.from(
    new Set(flags.filter((f) => f.severity === "reject").map((f) => f.message)),
  );
  return (
    "Our automatic document check could not accept your verification: " +
    reasons.join(" ") +
    " Please fix this and submit your verification again."
  ).slice(0, 1800);
}

// ---------------------------------------------------------------------------
// Fingerprints shared across accounts (same file or same ID number reused).
// ---------------------------------------------------------------------------

function fingerprintKey(value: string): string {
  const secret = process.env["KYC_VAULT_SIGNING_SECRET"] || "bq-sqwad-kyc-fingerprint";
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

export function idNumberFingerprint(countryCode: string, idNumber: string): string {
  const normalized = idNumber.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return fingerprintKey(`id:${countryCode.toUpperCase()}:${normalized}`);
}

async function claimFingerprint(
  fs: Firestore,
  key: string,
  uid: string,
  kind: "file" | "id_number",
): Promise<string | null> {
  const path = `kycFingerprints/${key}`;
  const existing = await fs.getDoc(path).catch(() => null);
  const owner = typeof existing?.["uid"] === "string" ? (existing["uid"] as string) : null;
  if (owner && owner !== uid) return owner;
  if (!owner) {
    await fs.setDoc(path, { uid, kind, createdAt: new Date().toISOString() }).catch(() => {});
  }
  return null;
}

// ---------------------------------------------------------------------------
// Full scan of a saved KYC profile.
// ---------------------------------------------------------------------------

async function downloadPrivateFile(path: string): Promise<Uint8Array | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(path, 120);
  if (error || !data?.signedUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(data.signedUrl, { signal: controller.signal });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.length > MAX_SCAN_BYTES ? bytes.subarray(0, MAX_SCAN_BYTES) : bytes;
  } finally {
    clearTimeout(timer);
  }
}

export interface RunFakeScanOptions {
  uid: string;
  trigger: "submit" | "manual";
  actorUid: string;
  /** Plain ID number, only available at submission time; it is never stored. */
  idNumber?: string | undefined;
  idTypeId?: string | undefined;
  /** Force a particular auto-reject behaviour (used by the dashboard button). */
  autoReject?: boolean;
}

export async function runKycFakeScan(
  fs: Firestore,
  options: RunFakeScanOptions,
): Promise<FakeScanResult | null> {
  const profile = await fs.getDoc(`kycProfiles/${options.uid}`).catch(() => null);
  if (!profile) return null;

  const settings = await getFakeScanSettings(fs);
  const flags: FakeScanFlag[] = [];
  const reports: FakeScanDocumentReport[] = [];

  const paths: Record<string, string> = {
    ...((profile["documentVaultPaths"] as Record<string, string> | undefined) || {}),
  };
  const facePath = profile["faceCaptureVaultPath"];
  if (typeof facePath === "string" && !Object.values(paths).includes(facePath)) {
    paths["face_capture"] = facePath;
  }

  const entries = Object.entries(paths).filter(([, p]) => typeof p === "string" && p);
  if (entries.length === 0) {
    flags.push({
      code: "NO_DOCUMENTS",
      severity: "reject",
      message: "No verification documents were received. Please upload your ID and selfie.",
    });
  }
  if (entries.length > 0 && !entries.some(([role]) => isSelfieRole(role))) {
    flags.push({
      code: "NO_SELFIE",
      severity: "review",
      message: "No selfie was found in this submission; compare the person another way.",
    });
  }

  let scanError: string | undefined;
  await Promise.all(
    entries.map(async ([role, path]) => {
      try {
        const bytes = await downloadPrivateFile(path);
        if (!bytes) {
          flags.push({
            code: "DOCUMENT_MISSING",
            severity: "review",
            message: `The ${friendlyDocumentName(role)} could not be opened from storage.`,
            document: role,
          });
          return;
        }
        const { report, flags: docFlags } = analyzeDocumentBytes(bytes, role);
        reports.push(report);
        flags.push(...docFlags);
      } catch (err) {
        scanError = err instanceof Error ? err.message : String(err);
      }
    }),
  );

  flags.push(...compareWithinSubmission(reports));

  // Same file already used by a different account.
  for (const r of reports) {
    const other = await claimFingerprint(
      fs,
      fingerprintKey(`file:${r.sha256}`),
      options.uid,
      "file",
    );
    if (other) {
      flags.push({
        code: "FILE_USED_BY_ANOTHER_ACCOUNT",
        severity: "reject",
        message: `Your ${friendlyDocumentName(r.role)} has already been used to verify a different account. Each person must use their own documents.`,
        document: r.role,
      });
    }
  }

  // Same ID number already used by a different account.
  const country = String(profile["kycCountry"] || "");
  let idHash =
    typeof profile["idNumberHash"] === "string" ? (profile["idNumberHash"] as string) : "";
  if (options.idNumber && country) {
    idHash = idNumberFingerprint(country, options.idNumber);
    const typeId = options.idTypeId || (profile["idTypeId"] as string | undefined);
    if (typeId) {
      const format = validateIdFormat(country, typeId, options.idNumber);
      if (!format.valid) {
        flags.push({
          code: "ID_NUMBER_FORMAT",
          severity: "review",
          message: format.message || "The ID number does not match the usual format for this ID.",
        });
      }
    }
  }
  if (idHash) {
    const other = await claimFingerprint(fs, idHash, options.uid, "id_number");
    if (other) {
      flags.push({
        code: "ID_NUMBER_USED_BY_ANOTHER_ACCOUNT",
        severity: "reject",
        message:
          "This ID number is already registered to a different account. Each person can only verify one account.",
      });
    }
  }

  const verdict = decideVerdict(flags);
  const currentStatus = String(profile["kycStatus"] || "");
  const shouldAutoReject =
    verdict === "likely_fake" &&
    (options.autoReject ?? settings.autoRejectLikelyFake) &&
    currentStatus !== "approved" &&
    currentStatus !== "rejected";

  const result: FakeScanResult = {
    verdict,
    flags,
    documents: reports,
    scannedAt: new Date().toISOString(),
    trigger: options.trigger,
    scannedBy: options.actorUid,
    autoRejected: false,
    engine: "bq-free-scan-v1",
    ...(scanError ? { error: scanError } : {}),
  };

  if (shouldAutoReject) {
    const { reviewKycProfile } = await import("@/lib/server/kyc/persistence");
    const reason = buildRejectionMessage(flags);
    await reviewKycProfile(fs, {
      uid: options.uid,
      reviewerUid: options.trigger === "submit" ? "system:fake-scan" : options.actorUid,
      status: "rejected",
      reason,
      notes: "Rejected by the built-in fake-document scan.",
    });
    result.autoRejected = true;
    await notifyApplicant(fs, options.uid, reason, profile).catch(() => {});
  }

  await fs
    .patchDoc(`kycProfiles/${options.uid}`, {
      fakeScan: result as unknown as Record<string, unknown>,
      ...(idHash ? { idNumberHash: idHash } : {}),
    })
    .catch(() => {});

  await writeAuditLog(fs, {
    action: result.autoRejected ? "kyc.fake_scan.auto_rejected" : "kyc.fake_scan.completed",
    actorUid: options.actorUid,
    targetType: "user",
    targetId: options.uid,
    reason: `Fake-document scan: ${verdict}`,
    metadata: { trigger: options.trigger, flagCodes: flags.map((f) => f.code) },
  }).catch(() => {});

  return result;
}

async function notifyApplicant(
  fs: Firestore,
  uid: string,
  reason: string,
  profile: Record<string, unknown>,
): Promise<void> {
  const now = new Date().toISOString();
  const notifId = `notif_kyc_${uid}_${Date.now()}`;
  await fs.setDoc(`notifications/${notifId}`, {
    id: notifId,
    recipientUid: uid,
    type: "kyc_decision",
    status: "rejected",
    title: "Identity Verification Rejected",
    message: reason,
    createdAt: now,
    read: false,
  });
  const outboxId = `mail_kyc_${uid}_${Date.now()}`;
  await fs.setDoc(`emailOutbox/${outboxId}`, {
    id: outboxId,
    toUid: uid,
    recipientEmail: (profile["officialEmail"] as string | undefined) || null,
    subject: "Update regarding your BQ Squad verification",
    template: "kyc_status_update",
    context: { status: "rejected", reason, notes: null },
    status: "queued",
    createdAt: now,
  });
}

/** Called right after a KYC submission is saved. Never throws and never blocks the user. */
export async function scanKycSubmission(
  fs: Firestore,
  input: { uid: string; idNumber?: string | undefined; idTypeId?: string | undefined },
): Promise<FakeScanResult | null> {
  try {
    const settings = await getFakeScanSettings(fs);
    if (!settings.autoScanOnSubmit) return null;
    return await runKycFakeScan(fs, {
      uid: input.uid,
      trigger: "submit",
      actorUid: "system:fake-scan",
      idNumber: input.idNumber,
      idTypeId: input.idTypeId,
    });
  } catch (err) {
    console.warn("[KYC] Fake-document scan failed; case stays in manual review:", err);
    return null;
  }
}
