import { describe, expect, it } from "vitest";
import {
  BROWSER_CORS_RULE_ID,
  browserUploadOrigins,
  buildBrowserCorsXml,
  corsAllowsBrowserUploads,
} from "./providers";

describe("browser upload CORS for storage buckets", () => {
  const origins = ["https://tv.bqsqwad.com"];

  it("adds a PUT rule for the site and keeps other rules", () => {
    const existing =
      "<CORSConfiguration><CORSRule><ID>other</ID><AllowedOrigin>https://x.test</AllowedOrigin><AllowedMethod>GET</AllowedMethod></CORSRule></CORSConfiguration>";
    const xml = buildBrowserCorsXml(existing, origins);
    expect(xml).toContain("<ID>other</ID>");
    expect(xml).toContain("<ID>" + BROWSER_CORS_RULE_ID + "</ID>");
    expect(xml).toContain("<AllowedMethod>PUT</AllowedMethod>");
    expect(xml).toContain("<AllowedOrigin>https://tv.bqsqwad.com</AllowedOrigin>");
    expect(corsAllowsBrowserUploads(xml, origins)).toBe(true);
  });

  it("replaces an older copy of our rule instead of duplicating it", () => {
    const first = buildBrowserCorsXml("", ["https://old.bqsqwad.com"]);
    const second = buildBrowserCorsXml(first, origins);
    expect(second.split("<ID>" + BROWSER_CORS_RULE_ID + "</ID>")).toHaveLength(2);
    expect(second).not.toContain("old.bqsqwad.com");
  });

  it("detects when the bucket does not allow browser uploads yet", () => {
    expect(corsAllowsBrowserUploads("", origins)).toBe(false);
    expect(corsAllowsBrowserUploads(buildBrowserCorsXml("", origins), ["https://other.test"])).toBe(
      false,
    );
  });

  it("only trusts the site's own and bqsqwad.com origins", () => {
    const request = new Request("https://tv.bqsqwad.com/api/public/v1/storage/intent", {
      headers: { origin: "https://evil.example" },
    });
    const result = browserUploadOrigins(request);
    expect(result).toContain("https://tv.bqsqwad.com");
    expect(result).not.toContain("https://evil.example");
  });
});
