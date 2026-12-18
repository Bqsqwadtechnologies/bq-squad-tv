/**
 * One rule for "is this document published?", used by the public page, the Documents Hub,
 * the terms check and the producer/provider consoles, so every screen agrees.
 * A page is published when its status is "published", or when it was scheduled and the
 * scheduled time has passed.
 */
export function isSitePagePublished(
  page: Record<string, unknown> | null | undefined,
  nowIso: string = new Date().toISOString(),
): boolean {
  if (!page || typeof page["body"] !== "string") return false;
  if (page["status"] === "published") return true;
  return (
    page["status"] === "scheduled" &&
    typeof page["scheduledPublishAt"] === "string" &&
    page["scheduledPublishAt"] <= nowIso
  );
}

/** The status every screen should show: a due scheduled page counts as published. */
export function effectiveSitePageStatus(
  page: Record<string, unknown> | null | undefined,
  nowIso: string = new Date().toISOString(),
): "published" | "scheduled" | "draft" {
  if (isSitePagePublished(page, nowIso)) return "published";
  return page?.["status"] === "scheduled" ? "scheduled" : "draft";
}
