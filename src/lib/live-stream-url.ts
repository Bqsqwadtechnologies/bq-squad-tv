/**
 * Rules for a provider stream link pasted into Live TV. Shared by the dashboard
 * form and the server so both give the same answer.
 */
export type StreamFormat = "hls" | "mp4";

export type StreamUrlCheck =
  { ok: true; url: string; format: StreamFormat } | { ok: false; message: string };

export function checkProviderStreamUrl(raw: string): StreamUrlCheck {
  const text = raw.trim();
  if (!text) return { ok: false, message: "Paste the provider's stream link." };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return {
      ok: false,
      message: "That doesn't look like a link. Paste the full address starting with https://",
    };
  }
  if (parsed.protocol === "http:") {
    return {
      ok: false,
      message:
        "This link starts with http://, which browsers block on a secure site. Ask the provider for the https:// version.",
    };
  }
  if (parsed.protocol === "rtmp:" || parsed.protocol === "rtmps:" || parsed.protocol === "srt:") {
    return {
      ok: false,
      message:
        "RTMP/SRT links are for sending video, not watching. Choose 'Broadcast from OBS' for those, or paste the provider's .m3u8 playback link.",
    };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, message: "Use a playback link that starts with https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: "Remove the username and password from the link." };
  }
  if (text.length > 2048) return { ok: false, message: "That link is too long." };
  const path = parsed.pathname.toLowerCase();
  const format: StreamFormat = /\.(mp4|m4v|webm)$/.test(path) ? "mp4" : "hls";
  return { ok: true, url: parsed.toString(), format };
}
