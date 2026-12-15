import type { Firestore } from "./firebase-admin";
import { videoWorkerRetryIsDue } from "./video-worker-policy";
import { isServerVideoConversionEnabled } from "./flags";

export async function wakeModalVideoWorker(fs: Firestore): Promise<void> {
  // Never start Modal while server conversion is switched off (it costs money per start).
  if (!(await isServerVideoConversionEnabled(fs))) return;
  // Never start the Modal endpoint unless a queued transcode is actually eligible.
  // Equality-only query: it needs no composite index, so a missing index can never hide work.
  const queuedJobs = await fs
    .query("videoTranscodeJobs", {
      filters: [{ field: "status", op: "EQUAL", value: "queued" }],
      limit: 50,
    })
    .catch((error) => {
      console.warn("Video worker wake could not read the job queue.", String(error).slice(0, 160));
      return [];
    });
  if (!queuedJobs.some((job) => videoWorkerRetryIsDue(job["nextAttemptAt"]))) return;
  const endpoint = (process.env["MODAL_WAKE_URL"] ?? "").trim();
  const secret = process.env["MODAL_WAKE_SECRET"] ?? "";
  if (!endpoint || secret.length < 32) {
    console.warn(
      "Video worker wake is not configured (MODAL_WAKE_URL / MODAL_WAKE_SECRET); the 5-minute scheduled poll will pick the job up.",
    );
    return;
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    console.error("Video worker wake URL is invalid.");
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    console.error("Video worker wake URL must be a secure HTTPS address.");
    return;
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok)
      console.warn("Video worker wake request was not accepted.", { status: response.status });
  } catch {
    console.warn("Video worker wake request failed; the scheduled fallback remains active.");
  }
}
