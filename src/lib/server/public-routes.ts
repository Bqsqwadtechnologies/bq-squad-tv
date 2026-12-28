/**
 * Reviewed public route allow-list.
 * Only genuinely unauthenticated endpoints belong here.
 * Any new route not guarded by a known auth check must be explicitly reviewed
 * and added here, or the route-guards test will fail.
 */
export const PUBLIC_ROUTE_ALLOWLIST = [
  "/api/public/v1/auth/web/config",
  "/api/public/v1/auth/web/session",
  "/api/public/v1/auth/web/session/logout",
  "/api/public/v1/auth/web/session/refresh",
  "/api/public/v1/config/client",
  "/api/public/v1/contact",
  "/api/public/v1/pages/$slug",
  "/api/public/firebase-schema-inspect",
  "/api/public/v1/ads/campaigns",
  "/api/public/v1/ads/serve",
  "/api/public/v1/ads/view",
  "/api/public/v1/ads/rotation",
  "/api/public/v1/epg/",
  "/api/public/v1/errors/beacon",
  "/api/public/v1/errors/report",
  "/api/public/v1/search/v2",
  "/api/public/v1/monitoring/client-errors",
  // Free trailers: anyone may watch one before paying for the title (POST needs the producer).
  "/api/public/v1/titles/$titleId/trailer",
] as const;

export function isPublicRoute(routePath: string): boolean {
  return (PUBLIC_ROUTE_ALLOWLIST as readonly string[]).includes(routePath);
}
