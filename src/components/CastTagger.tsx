import { useRef, useState } from "react";
import { AlertTriangle, Camera, Loader2, Plus, Trash2, UserRound } from "lucide-react";

export type CastTag = {
  actorName: string;
  characterName: string;
  photoUrl: string | null;
};

type Props = {
  value: CastTag[];
  onChange: (next: CastTag[]) => void;
  confirmed: boolean;
  onConfirmedChange: (next: boolean) => void;
  getHeaders: () => Promise<Record<string, string>>;
};

const MAX_TAGS = 50;

/**
 * Producers tag the real people in a title: photo, real name and the character they play.
 * Viewers who search that actor's or character's name find this title.
 */
export function CastTagger({ value, onChange, confirmed, onConfirmedChange, getHeaders }: Props) {
  const [uploadingIndex, setUploadingIndex] = useState<number | null>(null);
  const [error, setError] = useState("");
  const fileInputs = useRef<Array<HTMLInputElement | null>>([]);

  const update = (index: number, patch: Partial<CastTag>) => {
    onChange(value.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const add = () => {
    if (value.length >= MAX_TAGS) return;
    onChange([...value, { actorName: "", characterName: "", photoUrl: null }]);
  };

  const remove = (index: number) => {
    const next = value.filter((_, i) => i !== index);
    onChange(next);
    if (next.length === 0) onConfirmedChange(false);
  };

  async function uploadPhoto(index: number, file: File) {
    setError("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type.toLowerCase())) {
      setError("Use a JPEG, PNG or WebP photo.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError("The photo must be 8 MB or smaller.");
      return;
    }
    setUploadingIndex(index);
    try {
      let photo: Blob;
      try {
        photo = new Blob([await file.arrayBuffer()], { type: file.type });
      } catch {
        throw new Error(
          "We couldn't read that photo from your device. Save it to your gallery first, then pick it again.",
        );
      }
      const send = async () => {
        const body = new FormData();
        body.append("file", photo, file.name || "actor");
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
        response = await send();
      }
      const json = (await response.json().catch(() => ({}))) as {
        posterUrl?: string;
        error?: string | { message?: string };
        message?: string;
      };
      if (!response.ok || !json.posterUrl) {
        const message =
          typeof json.error === "string" ? json.error : (json.error?.message ?? json.message);
        throw new Error(message || "We couldn't save the photo. Please try again.");
      }
      update(index, { photoUrl: json.posterUrl });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "We couldn't save the photo.");
    } finally {
      setUploadingIndex(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-medium">Cast (actors and actresses)</label>
        <span className="text-[11px] text-muted-foreground">
          {value.length}/{MAX_TAGS}
        </span>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Add each person's real photo, real name and the character they play. Viewers who search
        their name or character will find this title.
      </p>

      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200 flex gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
        <span>
          Only tag people who actually appear in this title. Never tag a famous actor or character
          who is not in the scenes to attract searches. Titles with false tags can be rejected or
          removed.
        </span>
      </div>

      {value.map((row, index) => (
        <div
          key={index}
          className="flex flex-col sm:flex-row gap-3 rounded-lg border border-border p-3 bg-background"
        >
          <button
            type="button"
            onClick={() => fileInputs.current[index]?.click()}
            className="relative w-16 h-16 rounded-full overflow-hidden border border-border bg-muted flex items-center justify-center shrink-0 self-start"
            aria-label={row.photoUrl ? "Change photo" : "Add photo"}
          >
            {uploadingIndex === index ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : row.photoUrl ? (
              <img
                src={row.photoUrl}
                alt={row.actorName || "Actor"}
                className="w-full h-full object-cover"
              />
            ) : (
              <UserRound className="w-6 h-6 text-muted-foreground" />
            )}
            <span className="absolute bottom-0 right-0 bg-primary text-primary-foreground rounded-full p-1">
              <Camera className="w-3 h-3" />
            </span>
          </button>
          <input
            ref={(el) => {
              fileInputs.current[index] = el;
            }}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void uploadPhoto(index, file);
            }}
          />
          <div className="flex-1 grid sm:grid-cols-2 gap-2">
            <input
              type="text"
              value={row.actorName}
              maxLength={100}
              onChange={(e) => update(index, { actorName: e.target.value })}
              placeholder="Real name, e.g. Funke Akindele"
              className="px-3 py-1.5 rounded-lg border border-border bg-background text-sm"
            />
            <input
              type="text"
              value={row.characterName}
              maxLength={100}
              onChange={(e) => update(index, { characterName: e.target.value })}
              placeholder="Character name, e.g. Jenifa"
              className="px-3 py-1.5 rounded-lg border border-border bg-background text-sm"
            />
          </div>
          <button
            type="button"
            onClick={() => remove(index)}
            className="self-start p-2 rounded-lg hover:bg-muted text-rose-600"
            aria-label="Remove"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ))}

      {error && <p className="text-xs text-rose-600">{error}</p>}

      <button
        type="button"
        onClick={add}
        disabled={value.length >= MAX_TAGS}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border hover:bg-muted text-xs font-medium disabled:opacity-50"
      >
        <Plus className="w-3.5 h-3.5" />
        Tag an actor or actress
      </button>

      {value.length > 0 && (
        <label className="flex items-start gap-2 text-xs">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => onConfirmedChange(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            I confirm every person I tagged actually appears in this title, playing the character
            shown.
          </span>
        </label>
      )}
    </div>
  );
}

/** Rows ready to send: blank rows removed, names trimmed. */
export function cleanCastTags(rows: CastTag[]): CastTag[] {
  return rows
    .map((r) => ({
      actorName: r.actorName.trim().replace(/\s+/g, " "),
      characterName: r.characterName.trim().replace(/\s+/g, " "),
      photoUrl: r.photoUrl || null,
    }))
    .filter((r) => r.actorName.length > 0 || r.characterName.length > 0);
}
