import { describe, expect, it } from "vitest";
import { checkProviderStreamUrl } from "@/lib/live-stream-url";

describe("checkProviderStreamUrl", () => {
  it("accepts https HLS links with or without .m3u8", () => {
    expect(checkProviderStreamUrl(" https://a.example/live/index.m3u8 ")).toMatchObject({
      ok: true,
      format: "hls",
    });
    expect(checkProviderStreamUrl("https://a.example/play?id=1&token=x")).toMatchObject({
      ok: true,
      format: "hls",
    });
  });
  it("detects progressive video files", () => {
    expect(checkProviderStreamUrl("https://a.example/v.mp4")).toMatchObject({ format: "mp4" });
  });
  it("rejects http, RTMP and junk with a clear reason", () => {
    const http = checkProviderStreamUrl("http://a.example/x.m3u8");
    expect(http.ok).toBe(false);
    const rtmp = checkProviderStreamUrl("rtmp://a.example/live");
    expect(!rtmp.ok && rtmp.message).toContain("OBS");
    expect(checkProviderStreamUrl("not a link").ok).toBe(false);
    expect(checkProviderStreamUrl("").ok).toBe(false);
  });
});
