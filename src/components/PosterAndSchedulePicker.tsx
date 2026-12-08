import { useRef, useState } from "react";
import { CalendarClock, ImagePlus, Loader2, X } from "lucide-react";
import { describeSchedule, localDateTimeToIso, scheduleProblem } from "@/lib/title-schedule";
import { isOffline, OFFLINE_MESSAGE } from "@/lib/friendly-upload-error";

function minLocalDateTime(): string {
  const d = new Date(Date.now() + 5 * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Featured photo (poster) upload plus an optional go-live time, shared by the Zillionaire
 * and Producer upload studios. The poster uploads as soon as it is picked.
 */
export function PosterAndSchedulePicker({
  getHeaders,
  posterUrl,
  onPosterUrl,
  scheduledLocal,
  onScheduledLocal,
  disabled,
}: {
  getHeaders: () => Promise<Record<string, string>>;
  posterUrl: string;
  onPosterUrl: (url: string) => void;
  scheduledLocal: string;
  onScheduledLocal: (value: string) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [localPreview, setLocalPreview] = useState("");

  async function pick(file: File | undefined) {
    if (!file) return;
    setError("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError("Use a JPEG, PNG or WebP photo.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError("The poster photo must be 8 MB or smaller.");
      return;
    }
    if (isOffline()) {
      setError(OFFLINE_MESSAGE);
      return;
    }
    setUploading(true);
    try {
      // Copy the photo into memory first. Photos picked from cloud galleries on Android can
      // become unreadable after selection, which makes the browser fail the upload with a bare
      // "Failed to fetch". Reading it up front gives a clear message instead.
      let photo: Blob;
      try {
        photo = new Blob([await file.arrayBuffer()], { type: file.type });
      } catch {
        throw new Error(
          "We couldn't read that photo from your device. Save it to your phone's gallery first, then pick it again.",
        );
      }
      setLocalPreview(URL.createObjectURL(photo));
      const send = async () => {
        const body = new FormData();
        body.append("file", photo, file.name || "poster");
        return fetch("/api/public/v1/uploads/poster", {
          method: "POST",
          headers: await getHeaders(),
          body,
        });
      };
      let response: Response;
      try {
        response = await send();
      } catch {
        // One quiet retry for a dropped mobile connection before showing an error.
        try {
          response = await send();
        } catch {
          throw new Error(
            "The photo couldn't reach BQ SQWAD TV. Check your connection and try again.",
          );
        }
      }
      const json = (await response.json().catch(() => ({}))) as {
        posterUrl?: string;
        error?: string | { message?: string };
        message?: string;
      };
      if (!response.ok || !json.posterUrl) {
        const message =
          typeof json.error === "string" ? json.error : (json.error?.message ?? json.message);
        throw new Error(message || "We couldn't save the poster. Please try again.");
      }
      onPosterUrl(json.posterUrl);
    } catch (caught) {
      setLocalPreview("");
      setError(
        isOffline()
          ? OFFLINE_MESSAGE
          : caught instanceof Error
            ? caught.message
            : "We couldn't save the poster. Please try again.",
      );
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  const scheduleIso = localDateTimeToIso(scheduledLocal);
  const scheduleError = scheduledLocal ? scheduleProblem(scheduleIso || "invalid") : null;
  const shown = localPreview || posterUrl;

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2">
        <span className="text-xs font-bold">Featured photo (poster)</span>
        <div className="flex items-start gap-3">
          <button
            type="button"
            disabled={disabled || uploading}
            onClick={() => inputRef.current?.click()}
            className="relative grid h-36 w-24 shrink-0 place-items-center overflow-hidden rounded-xl border border-dashed border-current/30 bg-black/10 text-xs disabled:opacity-60"
            aria-label="Choose a poster photo"
          >
            {shown ? (
              <img src={shown} alt="Poster preview" className="h-full w-full object-cover" />
            ) : (
              <span className="flex flex-col items-center gap-1 p-2 text-center opacity-80">
                <ImagePlus className="h-5 w-5" /> Add photo
              </span>
            )}
            {uploading && (
              <span className="absolute inset-0 grid place-items-center bg-black/60 text-white">
                <Loader2 className="h-5 w-5 animate-spin" />
              </span>
            )}
          </button>
          <div className="space-y-1 text-[11px] opacity-80">
            <p>Shown on Home, Movies and the title page. Tall (2:3) photos look best.</p>
            {posterUrl && !uploading && (
              <button
                type="button"
                className="inline-flex items-center gap-1 font-bold underline"
                onClick={() => {
                  setLocalPreview("");
                  onPosterUrl("");
                }}
              >
                <X className="h-3 w-3" /> Remove photo
              </button>
            )}
          </div>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(event) => void pick(event.target.files?.[0])}
        />
        {error && <p className="text-xs text-red-400">{error}</p>}
      </div>
      <label className="space-y-2 block">
        <span className="text-xs font-bold flex items-center gap-1.5">
          <CalendarClock className="h-3.5 w-3.5" /> Go-live time (optional)
        </span>
        <input
          type="datetime-local"
          value={scheduledLocal}
          min={minLocalDateTime()}
          disabled={disabled}
          onChange={(event) => onScheduledLocal(event.target.value)}
          className="w-full rounded-xl border border-current/20 bg-transparent px-3 py-2 text-sm"
        />
        <p className="text-[11px] opacity-80">
          {scheduleError
            ? scheduleError
            : scheduleIso
              ? `Viewers will see it from ${describeSchedule(scheduleIso)}, once it's approved and ready.`
              : "Leave blank to go live as soon as it's approved and ready."}
        </p>
        {scheduledLocal && (
          <button
            type="button"
            className="text-[11px] font-bold underline"
            onClick={() => onScheduledLocal("")}
          >
            Clear go-live time
          </button>
        )}
      </label>
    </div>
  );
}
