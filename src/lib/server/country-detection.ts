import { normalizeCountryCode } from "./currency";

/**
 * Resolve the country from hosting-platform geolocation metadata first.
 * When the host does not expose a country header, use the client IP with
 * ipapi.co. Never accept a country code supplied in a request body.
 */
/** Country from hosting-platform metadata only: instant, no network call. */
export function headerCountryFromRequest(request: Request): string | null {
  const cf = (request as Request & { cf?: { country?: unknown } }).cf;
  const country =
    normalizeCountryCode(request.headers.get("cf-ipcountry")) ??
    normalizeCountryCode(cf?.country) ??
    normalizeCountryCode(request.headers.get("x-vercel-ip-country")) ??
    normalizeCountryCode(request.headers.get("x-nf-country"));
  // Cloudflare uses XX for unknown and T1 for Tor; neither is a real country.
  return country && country !== "XX" && country !== "T1" ? country : null;
}

const ipCountryCache = new Map<string, { country: string | null; expiresAt: number }>();

async function lookupIpCountry(ip: string): Promise<string | null> {
  const cached = ipCountryCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.country;
  const providers: Array<() => Promise<string | null>> = [
    async () => {
      const response = await fetch(`https://ipapi.co/${encodeURIComponent(ip)}/country/`, {
        headers: { accept: "text/plain" },
        signal: AbortSignal.timeout(2500),
        cache: "no-store",
      });
      return response.ok ? normalizeCountryCode((await response.text()).trim()) : null;
    },
    async () => {
      const response = await fetch(`https://api.country.is/${encodeURIComponent(ip)}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(2500),
        cache: "no-store",
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { country?: unknown };
      return normalizeCountryCode(body.country);
    },
    async () => {
      const response = await fetch(
        `https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code`,
        {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(2500),
          cache: "no-store",
        },
      );
      if (!response.ok) return null;
      const body = (await response.json()) as { success?: boolean; country_code?: unknown };
      return body.success === false ? null : normalizeCountryCode(body.country_code);
    },
  ];
  for (const provider of providers) {
    try {
      const country = await provider();
      if (country) {
        ipCountryCache.set(ip, { country, expiresAt: Date.now() + 60 * 60_000 });
        return country;
      }
    } catch {
      // Try the next provider.
    }
  }
  ipCountryCache.set(ip, { country: null, expiresAt: Date.now() + 5 * 60_000 });
  return null;
}

export async function detectCountryFromRequest(request: Request): Promise<string | null> {
  const trustedCountry = headerCountryFromRequest(request);
  if (trustedCountry) return trustedCountry;

  const forwarded = request.headers.get("x-forwarded-for");
  const forwardedAddresses =
    forwarded
      ?.split(",")
      .map((part) => part.trim())
      .filter(Boolean) ?? [];
  // The real client IP is the FIRST address in x-forwarded-for; later entries
  // are proxies/edge servers (often US-based), which made Nigerian visitors
  // resolve to the US and see USD. Use the first public address in the chain.
  const firstPublicForwarded = forwardedAddresses.find((ip) => isPublicIpLiteral(ip)) ?? null;
  const remoteIp =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-real-ip") ??
    firstPublicForwarded ??
    forwardedAddresses[0] ??
    null;
  if (!remoteIp || !isPublicIpLiteral(remoteIp)) return null;
  return lookupIpCountry(remoteIp);
}

function isPublicIpLiteral(value: string): boolean {
  if (value.length > 64) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) {
    const octets = value.split(".").map(Number);
    if (octets.some((part) => part > 255)) return false;
    const [a, b] = octets;
    if (a === undefined || b === undefined) return false;
    if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    return true;
  }
  // Accept syntactically valid IPv6 literals, excluding loopback, link-local,
  // unique-local and unspecified addresses.
  if (!/^[0-9a-f:]+$/i.test(value) || !value.includes(":")) return false;
  const normalized = value.toLowerCase();
  return (
    normalized !== "::1" &&
    normalized !== "::" &&
    !normalized.startsWith("fe8") &&
    !normalized.startsWith("fe9") &&
    !normalized.startsWith("fea") &&
    !normalized.startsWith("feb") &&
    !normalized.startsWith("fc") &&
    !normalized.startsWith("fd")
  );
}

/**
 * Best-effort uploader country for nearest-storage routing. Uses the hosting edge's
 * geolocation header instantly and only falls back to an IP lookup within `timeoutMs`,
 * so an upload never waits long on geolocation. Returns null when unknown.
 */
export async function detectUploaderCountry(
  request: Request,
  timeoutMs = 1500,
): Promise<string | null> {
  const fromHeader = headerCountryFromRequest(request);
  if (fromHeader) return fromHeader;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      detectCountryFromRequest(request).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
