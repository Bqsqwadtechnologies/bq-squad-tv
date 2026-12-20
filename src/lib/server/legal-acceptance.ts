import { ApiError, type Firestore } from "./firebase-admin";
import { isSitePagePublished } from "@/lib/legal/page-status";

export type LegalAudience = "public" | "producer" | "provider";

export function findUnfilledLegalPlaceholders(body: string): string[] {
  return [...new Set([...body.matchAll(/\{\{([a-z0-9_]+)\}\}/g)].map((match) => match[1] ?? ""))]
    .filter(Boolean)
    .sort();
}

const REQUIRED_BY_AUDIENCE: Record<LegalAudience, string[]> = {
  public: ["terms", "privacy-policy"],
  producer: ["terms", "privacy-policy", "producer-terms", "producer-policy"],
  provider: ["terms", "privacy-policy", "provider-terms"],
};

export async function getRequiredLegalPages(fs: Firestore, audience: LegalAudience) {
  const slugs = REQUIRED_BY_AUDIENCE[audience];
  const pages = await Promise.all(slugs.map((slug) => fs.getDoc("sitePages/" + slug)));
  return pages.map((page, index) => {
    const slug = slugs[index]!;
    const expectedAudience =
      slug === "terms" || slug === "privacy-policy"
        ? "public"
        : audience === "producer"
          ? "producer"
          : "provider";
    // A page saved without an audience tag or version number is still the published page;
    // treat it as the expected audience and version 1 instead of reporting "not ready".
    const pageAudience = page?.["audience"];
    const version = Number.isSafeInteger(page?.["version"]) ? (page!["version"] as number) : 1;
    if (
      !page ||
      !isSitePagePublished(page) ||
      (typeof pageAudience === "string" && pageAudience !== "" && pageAudience !== expectedAudience)
    ) {
      throw new ApiError(
        503,
        "LEGAL_PAGES_NOT_READY",
        "The required legal pages are not published yet. Please try again later.",
      );
    }
    if (typeof page["body"] !== "string" || !(page["body"] as string).trim()) {
      throw new ApiError(
        503,
        "LEGAL_PAGE_INCOMPLETE",
        "A required legal page is incomplete and cannot be accepted.",
      );
    }
    return {
      slug,
      version,
      title: String(page["title"] ?? slug),
      requiresReacceptance: page["requiresReacceptance"] === true,
    };
  });
}

export async function assertLegalAcceptance(
  fs: Firestore,
  uid: string,
  audience: LegalAudience = "public",
): Promise<void> {
  // Someone who has accepted the legal documents before is never asked again: a newer version
  // is announced with a notification, not a block. Only an account that has never accepted
  // any version of the required documents (a brand-new sign-up) must accept once.
  const pages = await getRequiredLegalPages(fs, audience);
  for (const page of pages) {
    for (let version = page.version; version >= 1; version -= 1) {
      const accepted = await fs.getDoc(
        "legalAcceptances/" + uid + "_" + page.slug + "_v" + version,
      );
      if (accepted && accepted["uid"] === uid && accepted["slug"] === page.slug) return;
    }
  }
  const first = pages[0];
  throw new ApiError(
    403,
    "LEGAL_ACCEPTANCE_REQUIRED",
    "Please review and accept the current service terms and privacy notice before continuing.",
    { audience, slug: first?.slug, version: first?.version },
  );
}

/** True when the platform's own legal pages are missing or unfinished (not the viewer's fault). */
export function isLegalReadinessError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === "LEGAL_PAGES_NOT_READY" || error.code === "LEGAL_PAGE_INCOMPLETE")
  );
}

/**
 * Compatibility helper for the playback route. Legal updates are informational and never
 * block a viewer's paid or free playback.
 */
export async function legalAcceptanceProblem(
  fs: Firestore,
  uid: string,
  audience: LegalAudience = "public",
): Promise<ApiError | null> {
  // A published legal update is informational and never blocks an existing viewer's playback.
  void fs;
  void uid;
  void audience;
  return null;
}

/**
 * Sign-up and producer verification: require the person to accept the documents that are
 * published, but never block them because the platform has not published a document yet.
 */
export async function assertLegalAcceptanceWhenPublished(
  fs: Firestore,
  uid: string,
  audience: LegalAudience = "public",
): Promise<void> {
  try {
    await assertLegalAcceptance(fs, uid, audience);
  } catch (error) {
    if (isLegalReadinessError(error)) {
      console.warn("[legal] documents not published; continuing", audience);
      return;
    }
    throw error;
  }
}
