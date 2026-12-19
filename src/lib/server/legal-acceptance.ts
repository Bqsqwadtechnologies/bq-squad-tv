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
  const pages = await getRequiredLegalPages(fs, audience);
  for (const page of pages) {
    const exact = await fs.getDoc(
      "legalAcceptances/" + uid + "_" + page.slug + "_v" + page.version,
    );
    let accepted = exact;
    if (!accepted && !page.requiresReacceptance) {
      for (let version = page.version - 1; version >= 1; version -= 1) {
        accepted = await fs.getDoc("legalAcceptances/" + uid + "_" + page.slug + "_v" + version);
        if (accepted) break;
      }
    }
    if (
      !accepted ||
      accepted["uid"] !== uid ||
      accepted["slug"] !== page.slug ||
      !Number.isSafeInteger(accepted["version"]) ||
      (page.requiresReacceptance && accepted["version"] !== page.version)
    ) {
      throw new ApiError(
        403,
        "LEGAL_ACCEPTANCE_REQUIRED",
        "Please review and accept the current service terms and privacy notice before continuing.",
        { audience, slug: page.slug, version: page.version },
      );
    }
  }
}

/** True when the platform's own legal pages are missing or unfinished (not the viewer's fault). */
export function isLegalReadinessError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === "LEGAL_PAGES_NOT_READY" || error.code === "LEGAL_PAGE_INCOMPLETE")
  );
}

/**
 * Like assertLegalAcceptance, but returns the problem instead of throwing it, so playback can
 * decide what to enforce. Platform-side readiness problems (terms or privacy page not
 * published yet) never block playback; a viewer who has not accepted the terms is only
 * asked to before paid playback.
 */
export async function legalAcceptanceProblem(
  fs: Firestore,
  uid: string,
  audience: LegalAudience = "public",
): Promise<ApiError | null> {
  try {
    await assertLegalAcceptance(fs, uid, audience);
    return null;
  } catch (error) {
    if (isLegalReadinessError(error)) {
      console.warn("[legal] legal pages not ready; playback continues", (error as ApiError).code);
      return error as ApiError;
    }
    if (error instanceof ApiError && error.code === "LEGAL_ACCEPTANCE_REQUIRED") return error;
    // Any other failure reading the legal records must not stop a video from playing.
    console.warn("[legal] legal check failed; playback continues", error);
    return null;
  }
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
