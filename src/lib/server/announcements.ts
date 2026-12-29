import type { Firestore } from "./firebase-admin";

export type Audience = "all" | "viewers" | "producers" | "providers";
export type BannerType = "info" | "warning" | "promotion";

export type Announcement = {
  id: string;
  title: string;
  message: string;
  targetAudience: Audience;
  bannerType: BannerType;
  active: boolean;
  ctaText: string | null;
  ctaLink: string | null;
  startDate: string;
  endDate: string | null;
  notifiedAt: string | null;
  notifiedCount: number | null;
  createdAt: string | null;
  updatedAt: string | null;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const AUDIENCES: Audience[] = ["all", "viewers", "producers", "providers"];
const TYPES: BannerType[] = ["info", "warning", "promotion"];

export function announcementFromDoc(
  doc: Record<string, unknown> & { __id?: string },
): Announcement {
  const audience = str(doc["targetAudience"]) as Audience;
  const type = str(doc["bannerType"]) as BannerType;
  return {
    id: str(doc["__id"] ?? doc["id"]),
    title: str(doc["title"]),
    message: str(doc["message"]),
    targetAudience: AUDIENCES.includes(audience) ? audience : "all",
    bannerType: TYPES.includes(type) ? type : "info",
    active: doc["active"] === true,
    ctaText: str(doc["ctaText"]) || null,
    ctaLink: str(doc["ctaLink"]) || null,
    startDate: str(doc["startDate"]),
    endDate: str(doc["endDate"]) || null,
    notifiedAt: str(doc["notifiedAt"]) || null,
    notifiedCount: typeof doc["notifiedCount"] === "number" ? doc["notifiedCount"] : null,
    createdAt: str(doc["createdAt"]) || null,
    updatedAt: str(doc["updatedAt"]) || null,
  };
}

/** Switched on, started, and not yet ended. */
export function isLive(a: Announcement, now = Date.now()): boolean {
  if (!a.active) return false;
  const start = Date.parse(a.startDate);
  if (Number.isFinite(start) && start > now) return false;
  const end = a.endDate ? Date.parse(a.endDate) : NaN;
  if (Number.isFinite(end) && end < now) return false;
  return true;
}

export async function listAnnouncements(fs: Firestore): Promise<Announcement[]> {
  const { rows } = await fs.queryAll("announcements");
  return rows
    .map(announcementFromDoc)
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

/** Account ids for an audience, read in full. */
export async function audienceUids(fs: Firestore, audience: Audience): Promise<string[]> {
  if (audience === "producers") {
    const { rows } = await fs.queryAll("producers");
    return rows
      .filter((p) => String(p["verificationStatus"] ?? "").toUpperCase() === "APPROVED")
      .map((p) => p.__id);
  }
  if (audience === "providers") {
    const { rows } = await fs.queryAll("providerUsers", {
      filters: [{ field: "status", op: "EQUAL", value: "ACTIVE" }],
    });
    return rows.map((r) => r.__id);
  }
  const { rows } = await fs.queryAll("users");
  return rows.filter((u) => u["disabled"] !== true && u["deletedAt"] == null).map((u) => u.__id);
}
