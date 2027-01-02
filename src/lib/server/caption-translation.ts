import { ApiError, type Firestore } from "@/lib/server/firebase-admin";
import { validateExternalUrlSafe } from "@/lib/server/channel-auto-tests";
import { captionLanguageName } from "@/lib/caption-languages";
import { parseCaptions, serializeVtt, type Cue } from "@/lib/server/vtt";

const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_CACHED_CHARS = 900_000; // stays under the 1 MiB document limit
const BATCH = 60;
const PARALLEL = 6;
const GATEWAY = "https://ai.gateway.lovable.dev/v1/chat/completions";
const MODEL = "google/gemini-2.5-flash";

/** Downloads a producer's caption file (WebVTT or SRT) and returns its cues. */
export async function loadSourceCaptions(url: string): Promise<Cue[]> {
  const safe = validateExternalUrlSafe(url);
  if (!safe.valid) {
    throw new ApiError(404, "CAPTIONS_UNAVAILABLE", "Captions are not available for this title.");
  }
  let response: Response;
  try {
    response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new ApiError(502, "CAPTIONS_FETCH_FAILED", "Captions could not be loaded right now.");
  }
  if (!response.ok) {
    throw new ApiError(502, "CAPTIONS_FETCH_FAILED", "Captions could not be loaded right now.");
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_SOURCE_BYTES) {
    throw new ApiError(413, "CAPTIONS_TOO_LARGE", "This caption file is too large.");
  }
  const body = await response.text();
  if (body.length > MAX_SOURCE_BYTES) {
    throw new ApiError(413, "CAPTIONS_TOO_LARGE", "This caption file is too large.");
  }
  const cues = parseCaptions(body);
  if (cues.length === 0) {
    throw new ApiError(404, "CAPTIONS_UNAVAILABLE", "Captions are not available for this title.");
  }
  return cues;
}

async function translateBatch(
  lines: string[],
  language: string,
  apiKey: string,
): Promise<string[]> {
  const response = await fetch(GATEWAY, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You translate film and TV subtitles. Keep the meaning, tone, slang and names natural " +
            "for viewers, keep line breaks (\\n) inside a line, and keep tags such as <i> as they are. " +
            'Reply only with JSON: {"lines": [...]} holding exactly one translated string per input line, in order.',
        },
        {
          role: "user",
          content: JSON.stringify({ translateTo: captionLanguageName(language), lines }),
        },
      ],
    }),
  });
  if (response.status === 429) {
    throw new ApiError(
      429,
      "TRANSLATION_BUSY",
      "Caption translation is busy. Please try again shortly.",
    );
  }
  if (response.status === 402) {
    throw new ApiError(
      503,
      "TRANSLATION_UNAVAILABLE",
      "Caption translation is not available right now.",
    );
  }
  if (!response.ok) {
    throw new ApiError(502, "TRANSLATION_FAILED", "Captions could not be translated right now.");
  }
  const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const content = data.choices?.[0]?.message?.content ?? "";
  try {
    const parsed = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "")) as {
      lines?: unknown;
    };
    const out = Array.isArray(parsed.lines) ? parsed.lines : [];
    if (out.length === lines.length && out.every((line) => typeof line === "string")) {
      return out as string[];
    }
  } catch {
    // fall through to the original lines
  }
  // A mismatched reply would shift every caption; keep this batch in the original words instead.
  return lines;
}

export async function translateCues(cues: Cue[], language: string): Promise<Cue[]> {
  const apiKey = process.env["LOVABLE_API_KEY"];
  if (!apiKey) {
    throw new ApiError(
      503,
      "TRANSLATION_UNAVAILABLE",
      "Caption translation is not available right now.",
    );
  }
  const batches: Cue[][] = [];
  for (let i = 0; i < cues.length; i += BATCH) batches.push(cues.slice(i, i + BATCH));
  const results: string[][] = new Array(batches.length);
  let next = 0;
  async function worker() {
    while (next < batches.length) {
      const index = next++;
      const batch = batches[index]!;
      results[index] = await translateBatch(
        batch.map((cue) => cue.text),
        language,
        apiKey!,
      );
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, batches.length) }, worker));
  return batches.flatMap((batch, b) =>
    batch.map((cue, i) => ({ timing: cue.timing, text: results[b]![i] ?? cue.text })),
  );
}

/**
 * Captions for [assetId] in [language] ("original" or a code). Each translation is made once
 * and kept, so later viewers get it instantly and it costs nothing more.
 */
export async function captionsFor(
  fs: Firestore,
  assetId: string,
  sourceUrl: string,
  language: string,
  canTranslate: boolean,
): Promise<string> {
  if (language === "original") return serializeVtt(await loadSourceCaptions(sourceUrl));
  const cachePath = `captionTranslations/${assetId}__${language}`;
  const cached = await fs.getDoc(cachePath).catch(() => null);
  if (cached && cached["sourceUrl"] === sourceUrl && typeof cached["vtt"] === "string") {
    return cached["vtt"];
  }
  if (!canTranslate) {
    throw new ApiError(401, "SIGN_IN_REQUIRED", "Sign in to translate captions.");
  }
  const vtt = serializeVtt(await translateCues(await loadSourceCaptions(sourceUrl), language));
  if (vtt.length <= MAX_CACHED_CHARS) {
    await fs
      .setDoc(cachePath, {
        assetId,
        language,
        sourceUrl,
        vtt,
        createdAt: new Date().toISOString(),
      })
      .catch(() => undefined);
  }
  return vtt;
}
